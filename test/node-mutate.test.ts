// Node のプリセットのミューテーションテスト（kit/node/mutate.mjs）の、テストの流し方（kit/node/stryker-runner.mjs と、判定の
// kit/node/mutate.ts）と、時間切れの当て直し。流し方は、作りもののリポジトリで、本物の Stryker を動かしても確かめる
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  addHits,
  dryRunResult,
  type MutantResult,
  retryRange,
  runMutant,
  settle,
  workers,
} from "../kit/node/mutate.ts";

test("並べる数: CPU の数の半分、最大 4（切り捨て）。1 つの CPU でも 1 つは流す", () => {
  assert.deepEqual([20, 3, 2, 1].map(workers), [4, 1, 1, 1]);
});

test("通った変異: プロセスごとに書き出した回数を、変異ごとに足し合わせる。形の合わない値と、0 回は数えない", () => {
  assert.deepEqual(addHits([{ "1": 2, "2": 1 }, { "1": 3, "3": 0, "4": "x", "5": "2" }, null, undefined, "x", 5]), {
    "1": 5,
    "2": 1,
  });
  assert.deepEqual(addHits([]), {});
});

test("最初の実行の結果: テストのファイルを 1 つのテストとして速い順に並べ、通った変異をそのテストの分にする。落ちたテストは理由を付けて失敗にする", () => {
  const r = dryRunResult([
    { test: "test/b.test.ts", ok: true, output: "", ms: 20, hits: { "1": 1 } },
    { test: "test/a.test.ts", ok: true, output: "", ms: 5, hits: {} },
    { test: "test/c.test.ts", ok: false, output: "落ちた", ms: 10, hits: { "2": 1 } },
  ]);
  assert.deepEqual(r, {
    status: "complete",
    tests: [
      { id: "test/a.test.ts", name: "test/a.test.ts", status: 0, timeSpentMs: 5 },
      { id: "test/c.test.ts", name: "test/c.test.ts", status: 1, timeSpentMs: 10, failureMessage: "落ちた" },
      { id: "test/b.test.ts", name: "test/b.test.ts", status: 0, timeSpentMs: 20 },
    ],
    mutantCoverage: {
      static: {},
      perTest: { "test/a.test.ts": {}, "test/c.test.ts": { "2": 1 }, "test/b.test.ts": { "1": 1 } },
    },
  });
  assert.deepEqual(Object.keys(r.mutantCoverage.perTest), ["test/a.test.ts", "test/c.test.ts", "test/b.test.ts"]);
});

test("変異ごとのテスト: 並びのとおり 1 つずつ流し、2 回とも落ちたテストで気づいたと数えて止める。1 回だけ落ちたテストは通ったと数える。どれも気づかなければ生き残り", async () => {
  /** テストごとの、流すたびの成否（尽きたら通る） */
  const fake = (outcomes: Record<string, boolean[]>) => {
    const ran: string[] = [];
    const run = (test: string) => {
      ran.push(test);
      const ok = outcomes[test]?.shift() ?? true;
      return Promise.resolve({ ok, output: ok ? "" : `${test} が落ちた`, ms: 1 });
    };
    return { ran, run };
  };
  const killed = fake({ b: [false, true], c: [false, false] });
  assert.deepEqual(await runMutant(["a", "b", "c", "d"], killed.run), {
    status: "killed",
    killedBy: ["c"],
    failureMessage: "c が落ちた",
    nrOfTests: 3,
  });
  assert.deepEqual(killed.ran, ["a", "b", "b", "c", "c"], "気づいたら、残りは流さない");
  const survived = fake({ a: [false, true] });
  assert.deepEqual(await runMutant(["a", "b"], survived.run), { status: "survived", nrOfTests: 2 });
  assert.deepEqual(survived.ran, ["a", "a", "b"]);
  assert.deepEqual(await runMutant([], fake({}).run), { status: "survived", nrOfTests: 0 });
});

test("Stryker で: 変異ごとに、それを通ったテストだけを流し（間接に import した先と、子プロセスで通った分も数える）、どのテストも通らない変異を見逃しとして出す。作業ツリーは元に戻す", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "stryker-runner-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const files: Record<string, string> = {
    "package.json": '{ "type": "module" }\n',
    "src/a.ts":
      "export function add(x: number, y: number) {\n  return x + y;\n}\nexport function sub(x: number, y: number) {\n  return x - y;\n}\n",
    "src/b.ts": "export const twice = (x: number) => x * 2;\n",
    "src/calc.ts": 'export { add } from "./a.ts";\n',
    "scripts/run.ts": 'import { sub } from "../src/a.ts";\nconsole.log(sub(5, 3));\n',
    // 流したテストを、有効にした変異（最初の実行では -）と組にして記録する
    "test/log.ts": [
      'import { appendFileSync } from "node:fs";',
      'export const log = (name: string) => appendFileSync("runs.log", `${process.env["__STRYKER_ACTIVE_MUTANT__"] ?? "-"} ${name}\\n`);',
    ].join("\n"),
    "test/add.test.ts": [
      'import assert from "node:assert/strict";',
      'import { test } from "node:test";',
      'import { add } from "../src/calc.ts";',
      'import { log } from "./log.ts";',
      'test("add", () => { log("add"); assert.equal(add(1, 2), 3); });',
    ].join("\n"),
    "test/spawn.test.ts": [
      'import assert from "node:assert/strict";',
      'import { execFileSync } from "node:child_process";',
      'import { test } from "node:test";',
      'import { log } from "./log.ts";',
      'test("sub", () => { log("spawn"); assert.equal(execFileSync(process.execPath, ["scripts/run.ts"], { encoding: "utf8" }), "2\\n"); });',
    ].join("\n"),
    "test/none.test.ts":
      'import { test } from "node:test";\nimport { log } from "./log.ts";\ntest("none", () => log("none"));\n',
  };
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
  const script = fileURLToPath(new URL("../kit/node/mutate.mjs", import.meta.url));
  const r = spawnSync(
    "node",
    [
      "--import",
      "data:text/javascript,process.env.__STRYKER_ACTIVE_MUTANT__='0'",
      script,
      "src/a.ts:1-6",
      "src/b.ts:1-1",
    ],
    { cwd: dir, encoding: "utf8" },
  );
  assert.equal(r.status, 0, r.stderr);
  assert.equal(
    r.stdout,
    "src/b.ts:1:22 (x: number) => x * 2 → () => undefined\nsrc/b.ts:1:37 x * 2 → x / 2\n",
    "add と sub の変異には気づき、テストの無い b.ts の変異は見逃しとして出す",
  );
  const runs = readFileSync(join(dir, "runs.log"), "utf8").trim().split("\n");
  assert.deepEqual(
    runs.filter((line) => line.startsWith("- ")).toSorted(),
    ["- add", "- none", "- spawn"],
    "最初は外側の変異を引き継がず、すべてのテストを 1 回ずつ流す",
  );
  const byMutant = Map.groupBy(
    runs.filter((line) => !line.startsWith("- ")),
    (line) => line.split(" ")[0],
  );
  assert.deepEqual(
    [...byMutant.values()].map((lines) => [...new Set(lines.map((line) => line.split(" ")[1]))].join()).toSorted(),
    ["add", "add", "spawn", "spawn"],
    "間接に import する add の変異には add のテストだけ、子プロセスでだけ通る sub の変異には spawn のテストだけを流す",
  );
  for (const name of ["src/a.ts", "src/b.ts"]) assert.equal(readFileSync(join(dir, name), "utf8"), files[name], name);
});

/** 結果の 1 件 */
const result = (status: string, line: number, replacement = "true", mutatorName = "BooleanLiteral"): MutantResult => ({
  fileName: "/r/src/a.ts",
  location: { start: { line, column: 8 }, end: { line: line + 2, column: 3 } },
  replacement,
  mutatorName,
  status,
});

test("時間切れの当て直し: 結果の位置（行・列とも 1 から）を、Stryker の範囲（行は 1 から、列は 0 から）にする", () => {
  assert.equal(retryRange("src/a.ts", result("Timeout", 2).location), "src/a.ts:2:7-4:2");
});

test("時間切れの当て直し: 時間切れの結果を、当て直した同じ変異の結果に置き換える。当て直しで見つからなければ時間切れのまま", () => {
  const first = [
    result("Killed", 1),
    result("Timeout", 2),
    result("Timeout", 5),
    result("Survived", 9),
    result("Timeout", 12),
  ];
  const retried = [
    result("Survived", 2), // 同じ変異（置き換える）
    result("Killed", 3), // 範囲に入っただけの、ほかの変異（使わない）
    result("Killed", 5, "false"), // 置き換えた先が違う
    result("Killed", 5, "true", "ConditionalExpression"), // 変異の種類が違う
    { ...result("Killed", 5), location: { start: { line: 5, column: 9 }, end: { line: 7, column: 3 } } }, // 位置が違う
    { ...result("Killed", 5), location: { start: { line: 5, column: 8 }, end: { line: 7, column: 4 } } },
    { ...result("Killed", 5), location: { start: { line: 5, column: 8 }, end: { line: 8, column: 3 } } },
    { ...result("Killed", 5), location: { start: { line: 6, column: 8 }, end: { line: 7, column: 3 } } },
    { ...result("Killed", 5), fileName: "/r/src/b.ts" },
    result("Timeout", 12), // 当て直しても終わらない
  ];
  assert.deepEqual(
    settle(first, retried).map((r) => `${r.location.start.line} ${r.status}`),
    ["1 Killed", "2 Survived", "5 Timeout", "9 Survived", "12 Timeout"],
  );
  assert.deepEqual(settle(first, []), first);
});

test("プラグインの実行エラーは未完了で終了し、生き残りだけを標準出力に返す", (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "decision-errors-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  writeFileSync(join(cwd, "package.json"), '{"type":"module"}');
  writeFileSync(join(cwd, "flags.ts"), "export const a = true;\nexport const b = false;\n");
  const plugin = join(cwd, "runner.mjs");
  writeFileSync(
    plugin,
    `
    class Runner {
      static inject = [];
      capabilities() { return { reloadEnvironment: true }; }
      async dryRun() { return { status: "complete", tests: [{ id: "t", name: "t", status: 0, timeSpentMs: 1 }] }; }
      async mutantRun({ activeMutant }) {
        return activeMutant.replacement === "false"
          ? { status: "error", errorMessage: "runner failed" }
          : { status: "survived", nrOfTests: 1 };
      }
    }
    export const strykerPlugins = [{ kind: "TestRunner", name: "kit-node", injectableClass: Runner }];
  `,
  );
  const script = fileURLToPath(new URL("../kit/node/mutate.mjs", import.meta.url));
  const result = spawnSync("node", [script, "--plugin", plugin, "flags.ts"], { cwd, encoding: "utf8" });
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /RuntimeError.*runner failed/);
  assert.equal(result.stdout.trim(), "flags.ts:2:18 false → true");
});

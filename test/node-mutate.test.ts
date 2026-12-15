// Node のプリセットのミューテーションテスト（kit/node/mutate.mjs）の判定（kit/node/mutate.ts）: 変異ごとに流すテストの選び方と、
// 時間切れの当て直し。選び方は、作りもののリポジトリで、実際に変異を入れて落ちるテストが、選んだテストに含まれることも確かめる
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { type MutantResult, retryRange, settle, testCommand, testsReaching } from "../kit/node/mutate.ts";

/** 名前と中身の組からの read（無いファイルは null） */
const reader = (files: Record<string, string>) => (path: string) => files[path] ?? null;

test("流すテスト: 直接・間接に import するテストと、子プロセスで動かすスクリプトを通じて使うテストを、テストの並びで選ぶ", () => {
  const files = {
    "src/a.ts": "export const a = 1;",
    "src/b.ts": 'import { a } from "./a.ts";\nexport const b = a;',
    "src/c.ts": "export const c = 1;",
    "scripts/run.mjs": 'import { a } from "../src/a.ts";',
    "test/spawn.test.ts": 'spawnSync("node", ["scripts/run.mjs"]);',
    "test/indirect.test.ts": 'import { b } from "../src/b.ts";',
    "test/direct.test.ts": "import { a } from '../src/a.ts';",
    "test/other.test.ts": 'import { c } from "../src/c.ts";',
  };
  const reaching = testsReaching(
    ["test/direct.test.ts", "test/indirect.test.ts", "test/other.test.ts", "test/spawn.test.ts"],
    reader(files),
  );
  assert.deepEqual(reaching("src/a.ts"), ["test/direct.test.ts", "test/indirect.test.ts", "test/spawn.test.ts"]);
  assert.deepEqual(reaching("src/b.ts"), ["test/indirect.test.ts"]);
  assert.deepEqual(reaching("src/c.ts"), ["test/other.test.ts"]);
  assert.deepEqual(reaching("src/d.ts"), [], "どのテストもたどり着かない");
});

test("流すテスト: 指す文字は、./ と ../ ならそのファイルから、ほかはリポジトリの直下とそのファイルの両方から解き、あるファイルだけをたどる", () => {
  const files = {
    "kit/a.ts": "export const a = 1;",
    "kit/b.ts": "export const b = 1;",
    "kit/sub/c.ts": "export const c = 1;",
    "kit/sub/d.mjs": 'const x = "c.ts"; const y = "kit/b.ts"; const z = "../a.ts";',
    "kit/e.json": '{ "files": ["kit/sub/d.mjs"] }',
    "test/t.test.ts": 'readFileSync("kit/e.json"); const q = `${x}/kit/none.ts`;',
  };
  const reaching = testsReaching(["test/t.test.ts"], reader(files));
  for (const file of ["kit/e.json", "kit/sub/d.mjs", "kit/sub/c.ts", "kit/b.ts", "kit/a.ts"]) {
    assert.deepEqual(reaching(file), ["test/t.test.ts"], file);
  }
  assert.deepEqual(reaching("kit/none.ts"), []);
});

test("流すテスト: 拡張子の付いたファイルの名前だけを指す文字と見る。語の途中や glob、リポジトリの外、node_modules はたどらない", () => {
  const files = {
    "a.ts": "",
    "a.tsx": "",
    "b.json": "",
    "x.ts": "",
    "node_modules/m/index.js": "",
    "src/g.test.ts": "",
    "src/h.mjs": "",
    "test/t.test.ts": [
      '"a.tsx"', // 拡張子が違う（a.ts の続き）
      '"b.json.bak"', // .json の後に続きがある
      '"ab.ts"', // 無いファイル
      "fix.ts", // 語の途中（x.ts）
      '"src/*.test.ts" "src/**/g.test.ts"', // glob
      '"../../a.ts"', // リポジトリの外
      '"node_modules/m/index.js"',
      "@src/h.mjs", // 直前が名前に使う文字
    ].join("\n"),
  };
  const reaching = testsReaching(["test/t.test.ts"], reader(files));
  for (const file of Object.keys(files).filter((f) => f !== "test/t.test.ts")) {
    assert.deepEqual(reaching(file), [], file);
  }
  const ok = testsReaching(
    ["t.test.ts"],
    reader({
      "t.test.ts": '"a.ts" (b.json) =c.mjs,d.cjs;e.mts`f.cts',
      ...empty("a.ts", "b.json", "c.mjs", "d.cjs", "e.mts", "f.cts"),
    }),
  );
  for (const file of ["a.ts", "b.json", "c.mjs", "d.cjs", "e.mts", "f.cts"])
    assert.deepEqual(ok(file), ["t.test.ts"], file);
});

/** 空のファイルの組 */
function empty(...names: string[]): Record<string, string> {
  return Object.fromEntries(names.map((name) => [name, ""]));
}

test("流すテスト: たどったファイルは 1 度だけ読み、つながりが輪になっても止まる", () => {
  const read: string[] = [];
  const files: Record<string, string> = {
    "a.ts": '"b.ts"',
    "b.ts": '"a.ts" "c.ts"',
    "c.ts": "",
    "t1.test.ts": '"a.ts"',
    "t2.test.ts": '"b.ts"',
  };
  const reaching = testsReaching(["t1.test.ts", "t2.test.ts"], (path) => {
    read.push(path);
    return files[path] ?? null;
  });
  assert.deepEqual(reaching("c.ts"), ["t1.test.ts", "t2.test.ts"]);
  assert.deepEqual(reaching("a.ts"), ["t1.test.ts", "t2.test.ts"]);
  assert.deepEqual(read.toSorted(), ["a.ts", "b.ts", "c.ts", "t1.test.ts", "t2.test.ts"]);
});

test("流すテスト: 選ばなかったテストは、変異に気づけない（作りもののリポジトリで、実際に変異を入れて流す）", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "reach-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const files: Record<string, string> = {
    "src/a.ts": "export const add = (x: number, y: number) => x + y;\n",
    "src/b.ts": 'import { add } from "./a.ts";\nexport const twice = (x: number) => add(x, x);\n',
    "src/c.ts": "export const one = 1;\n",
    "scripts/run.mjs": 'import { add } from "../src/a.ts";\nconsole.log(add(1, 2));\n',
    "test/direct.test.ts":
      'import assert from "node:assert";\nimport { add } from "../src/a.ts";\nassert.equal(add(1, 2), 3);\n',
    "test/indirect.test.ts":
      'import assert from "node:assert";\nimport { twice } from "../src/b.ts";\nassert.equal(twice(2), 4);\n',
    "test/spawn.test.ts": [
      'import assert from "node:assert";',
      'import { execFileSync } from "node:child_process";',
      'assert.equal(execFileSync("node", ["scripts/run.mjs"], { encoding: "utf8" }), "3\\n");',
    ].join("\n"),
    "test/other.test.ts":
      'import assert from "node:assert";\nimport { one } from "../src/c.ts";\nassert.equal(one, 1);\n',
  };
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
  const tests = Object.keys(files).filter((name) => name.endsWith(".test.ts"));
  // 作りもののテストは、先頭で確かめるだけのスクリプトなので、node で動かす（落ちれば 0 以外で終わる）
  const failing = () => tests.filter((name) => spawnSync("node", [name], { cwd: dir, encoding: "utf8" }).status !== 0);
  assert.deepEqual(failing(), [], "変異の無いときは、どれも通る");
  writeFileSync(join(dir, "src/a.ts"), files["src/a.ts"]?.replace("x + y", "x - y") ?? "");
  const reaching = testsReaching(tests, (path) => {
    try {
      return statSync(join(dir, path)).isFile() ? readFileSync(join(dir, path), "utf8") : null;
    } catch {
      return null;
    }
  });
  assert.deepEqual(failing(), ["test/direct.test.ts", "test/indirect.test.ts", "test/spawn.test.ts"]);
  assert.deepEqual(reaching("src/a.ts"), failing(), "落ちるテストを、すべて選ぶ");
});

test("流すコマンド: 選んだテストを並びのとおり 1 つずつ流し、落ちたテストはもう 1 度流す。テストが無ければ、何も流さず通す", () => {
  const twice = (tests: string) => `(node --test "${tests}" || node --test "${tests}")`;
  assert.equal(
    testCommand(["test/b.test.ts", "test/a.test.ts"]),
    `${twice("test/b.test.ts")} && ${twice("test/a.test.ts")}`,
  );
  assert.equal(testCommand([]), "node -e 0");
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

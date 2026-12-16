import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { compareSurvivors } from "../kit/node/mutate.ts";
import { collect, decision, evaluate } from "./decision.ts";

test("判定を毎回読み直し、期待値との違いと実行エラーを分ける", async () => {
  let input = 1;
  const load = () => {
    const captured = input;
    decision("読込時の値", () => assert.equal(captured, 1));
    return Promise.resolve();
  };
  assert.equal(await evaluate(await collect(load)), undefined);
  input++;
  assert.equal(await evaluate(await collect(load)), "読込時の値");
  await assert.rejects(
    evaluate([
      {
        name: "異常",
        check: () => {
          throw new Error("異常");
        },
      },
    ]),
    /異常/,
  );
  await assert.rejects(
    collect(() => Promise.resolve()),
    /0 件/,
  );
});

test("変異した判定から出た例外だけを検出として扱う", async () => {
  const cases = [
    {
      name: "判定",
      check: () => {
        throw new TypeError("null");
      },
    },
  ];
  assert.equal(await evaluate(cases, import.meta.url), "判定: null");
  await assert.rejects(evaluate(cases, "別のモジュール"), /null/);
});

test("実際のランナーは読込時の変異を検出し、次回は元の値に戻す", (t) => {
  // 通常のアプリと変異したモジュールを同じパスで読み込まない。ランナー専用の小さなプロジェクトを作る。
  const cwd = mkdtempSync(join(tmpdir(), "decision-runner-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  for (const dir of ["scripts", "test"]) mkdirSync(join(cwd, dir));
  for (const file of ["scripts/decision-runner.mjs", "test/decision.ts"]) copyFileSync(file, join(cwd, file));
  writeFileSync(join(cwd, "ttl.ts"), 'export const ttl = globalThis.__stryker__.activeMutant === "ttl" ? 0 : 3600;');
  writeFileSync(
    join(cwd, "test/ttl.test.ts"),
    `
    import assert from "node:assert/strict";
    import { decision } from "./decision.ts";
    import { ttl } from "../ttl.ts";
    decision("期限", () => assert.equal(ttl, 3600));
  `,
  );
  const result = spawnSync(
    "node",
    [
      "--input-type=module",
      "-e",
      `
    import assert from "node:assert/strict";
    import { strykerPlugins, suites } from "./scripts/decision-runner.mjs";
    const runner = new strykerPlugins[0].injectableClass();
    const fileName = "ttl.ts";
    suites[fileName] = ["ttl"];
    const run = id => runner.mutantRun({ activeMutant: { id, fileName } });
    assert.equal((await run("normal")).status, "survived");
    assert.equal((await run("ttl")).status, "killed");
    assert.equal((await run("normal")).status, "survived");
  `,
    ],
    { cwd, encoding: "utf8" },
  );
  assert.equal(result.status, 0, result.stderr);
});

test("検出差は両方向に分け、順不同で重複も照合する", () => {
  const diff = compareSurvivors("共通\n旧のみ\n共通\n", "共通\n新のみ\n");
  assert.deepEqual(diff, { previous: ["旧のみ", "共通"], current: ["新のみ"] });
  assert.deepEqual(compareSurvivors("a\nb", "b\na"), { previous: [], current: [] });
});

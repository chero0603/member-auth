import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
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

test("実際のランナーは登録期限の読込時の変異を検出し、次回は元の値に戻す", () => {
  // 通常検査のモジュールと混ざらないように、子プロセス内の読込だけで変異を模擬する。
  const result = spawnSync(
    "node",
    [
      "--input-type=module",
      "-e",
      `
    import assert from "node:assert/strict";
    import { registerHooks } from "node:module";
    import { readFileSync } from "node:fs";
    import { strykerPlugins } from "./scripts/decision-runner.mjs";
    const runner = new strykerPlugins[0].injectableClass();
    const fileName = "src/domain/signup.ts";
    const source = readFileSync(fileName, "utf8").replace("60 * 60;", 'globalThis.__stryker__.activeMutant === "ttl" ? 0 : 3600;');
    registerHooks({ load(url, context, next) {
      if (new URL(url).pathname.endsWith("/" + fileName)) return { format: "module-typescript", source, shortCircuit: true };
      return next(url, context);
    }});
    const run = id => runner.mutantRun({ activeMutant: { id, fileName } });
    assert.equal((await run("normal")).status, "survived");
    assert.equal((await run("ttl")).status, "killed");
    assert.equal((await run("normal")).status, "survived");
  `,
    ],
    { encoding: "utf8" },
  );
  assert.equal(result.status, 0, result.stderr);
});

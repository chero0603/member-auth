import assert from "node:assert/strict";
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

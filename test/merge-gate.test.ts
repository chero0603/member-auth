// マージの関門（.claude/hooks/merge-gate.mjs）が、手元の確かめ（local-test）の記録を見て止めるかの判定（src/verify-gate.ts）
import assert from "node:assert/strict";
import { test } from "node:test";
import { localTestBlocker, localTestDescription } from "../src/verify-gate.ts";

const MAIN = "c".repeat(40);
const passed = { state: "success", description: localTestDescription(MAIN) };

test("最新のコミットの local-test が合格で、確かめたときの main が今の main と同じなら通す", () => {
  assert.equal(localTestBlocker(passed, MAIN), null);
});

test("local-test の記録が無い・合格でない・確かめた後に main が進んでいるときは止め、次にすることを返す", () => {
  assert.match(localTestBlocker(undefined, MAIN) ?? "", /local-test の記録がありません。npm run verify/);
  for (const state of ["failure", "error", "pending"]) {
    assert.match(localTestBlocker({ ...passed, state }, MAIN) ?? "", /合格していません/, state);
  }
  assert.match(localTestBlocker(passed, "d".repeat(40)) ?? "", /main が進んでいます。main を取り込んで/);
  assert.match(
    localTestBlocker({ state: "success", description: "" }, MAIN) ?? "",
    /main が進んでいます/,
    "説明が無い",
  );
});

test("記録の説明には、確かめたときの main の SHA を入れ、GitHub の上限（140 文字）に収める", () => {
  assert.ok(localTestDescription(MAIN).includes(MAIN));
  assert.ok(localTestDescription(MAIN).length <= 140, localTestDescription(MAIN));
});

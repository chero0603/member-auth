// ほかの会員のものかを知らせる確認の回数制限（docs/rules.md「確認コードの再送」の上限）。回数の記録（D1）と時刻を差し替える
import assert from "node:assert/strict";
import { decision as test } from "./decision.ts";
import { limitTakenCheck } from "../src/usecases/taken-check.ts";
import { memoryThrottle, T0 } from "./helpers.ts";

const IP = "203.0.113.1";

test("同じ IP アドレスからは 1 時間に 30 回まで確かめられ、31 回目は再開の時刻を知らせる", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: T0 });
  const store = memoryThrottle();
  for (let i = 0; i < 30; i++) assert.equal(await limitTakenCheck(store, IP), null, `${i + 1} 回目`);
  assert.equal(await limitTakenCheck(store, IP), "確認の回数の上限に達しました。10:00以降にお試しください。");
  // ほかの IP アドレスは数えない
  assert.equal(await limitTakenCheck(store, "203.0.113.2"), null);
  // 1 時間たてば、また確かめられる
  t.mock.timers.setTime(T0 + 3600_000);
  assert.equal(await limitTakenCheck(store, IP), null);
});

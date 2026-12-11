import assert from "node:assert/strict";
import { test } from "node:test";
import { afterSend, judge, type Limit } from "../src/domain/throttle.ts";

// README「確認コードの再送」: 同じ送り先は 1 時間に 5 回まで、再送の間隔は 30 秒 → 60 秒 → 以降 120 秒
const RESEND: Limit = { windowSec: 3600, max: 5, minGapSec: [30, 60, 120] };
const S = 1000;

test("記録が無ければ送れる", () => {
  assert.deepEqual(judge(null, RESEND, 0), { ok: true });
});

test("再送の間隔は、送るたびに 30 秒 → 60 秒 → 120 秒と延び、以降は 120 秒", () => {
  const cases = [
    { count: 1, gap: 30 },
    { count: 2, gap: 60 },
    { count: 3, gap: 120 },
    { count: 4, gap: 120 },
  ];
  for (const { count, gap } of cases) {
    const row = { count, windowStart: 0, lastAt: 100 * S };
    assert.deepEqual(
      judge(row, RESEND, 100 * S + gap * S - 1),
      { ok: false, reason: "gap", retryAfterSec: 1 },
      `${count} 回送ったあと、${gap} 秒たつ前`,
    );
    assert.deepEqual(judge(row, RESEND, 100 * S + gap * S), { ok: true }, `${count} 回送ったあと、${gap} 秒たったとき`);
  }
});

test("上限に達したら、最初に送ってから 1 時間たつまで送れない（あと何秒かを返す）", () => {
  const row = { count: 5, windowStart: 0, lastAt: 330 * S };
  assert.deepEqual(judge(row, RESEND, 1000 * S), { ok: false, reason: "max", retryAfterSec: 2600 });
  assert.deepEqual(judge(row, RESEND, 3600 * S), { ok: true });
});

test("送った回数は 1 時間の窓の中で数え、窓が切れたら数え直す", () => {
  assert.deepEqual(afterSend(null, RESEND, 5 * S), { count: 1, windowStart: 5 * S });
  const row = { count: 2, windowStart: 5 * S, lastAt: 100 * S };
  assert.deepEqual(afterSend(row, RESEND, 200 * S), { count: 3, windowStart: 5 * S });
  assert.deepEqual(afterSend(row, RESEND, 3605 * S), { count: 1, windowStart: 3605 * S });
});

test("間隔を決めていない制限は、回数だけを見る", () => {
  const ip: Limit = { windowSec: 3600, max: 30 };
  assert.deepEqual(judge({ count: 29, windowStart: 0, lastAt: 10 * S }, ip, 10 * S), { ok: true });
  assert.equal(judge({ count: 30, windowStart: 0, lastAt: 10 * S }, ip, 10 * S).ok, false);
});

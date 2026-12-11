import assert from "node:assert/strict";
import { test } from "node:test";
import { judge, judgeAll, type Limit } from "../src/domain/throttle.ts";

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

test("間隔を決めていない制限は、回数だけを見る", () => {
  const ip: Limit = { windowSec: 3600, max: 30 };
  assert.deepEqual(judge({ count: 29, windowStart: 0, lastAt: 10 * S }, ip, 10 * S), { ok: true });
  assert.equal(judge({ count: 30, windowStart: 0, lastAt: 10 * S }, ip, 10 * S).ok, false);
});

test("いくつかの制限をまとめて判定する: 理由は並べた順で最初にかかった制限、あと何秒かは、かかった制限がすべて外れるまで", () => {
  assert.deepEqual(judgeAll([{ ok: true }, { ok: true }]), { ok: true });
  // 1 時間の上限（あと 3150 秒）と 1 日の上限（あと 82350 秒）
  assert.deepEqual(
    judgeAll([
      { ok: false, reason: "max", retryAfterSec: 3150 },
      { ok: false, reason: "max", retryAfterSec: 82350 },
      { ok: true },
    ]),
    { ok: false, reason: "max", retryAfterSec: 82350 },
  );
  // 送ったばかり（間隔）が先なら、理由は間隔のまま
  assert.deepEqual(
    judgeAll([
      { ok: false, reason: "gap", retryAfterSec: 20 },
      { ok: false, reason: "max", retryAfterSec: 600 },
    ]),
    { ok: false, reason: "gap", retryAfterSec: 600 },
  );
});

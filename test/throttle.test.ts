import assert from "node:assert/strict";
import { decision as test } from "./decision.ts";
import { judge, judgeAll, type Limit, limitKeyIp } from "../src/domain/throttle.ts";

// docs/rules.md「確認コードの再送」: 同じ送り先は 1 時間に 5 回まで、再送の間隔は 30 秒 → 60 秒 → 以降 120 秒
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
  const start = 10000 * S;
  const row = { count: 5, windowStart: start, lastAt: start + 330 * S };
  assert.deepEqual(judge(row, RESEND, start + 1000 * S), { ok: false, reason: "max", retryAfterSec: 2600 });
  assert.deepEqual(judge(row, RESEND, start + 3600 * S), { ok: true });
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

test("IP ごとの回数制限は、IPv6 では /64 をまとめて 1 つと数える（アドレスを変えて上限をすり抜けられないように）", () => {
  const key = limitKeyIp("2001:db8:1:2:aaaa:bbbb:cccc:1");
  assert.equal(key, "2001:db8:1:2::/64");
  for (const same of [
    "2001:db8:1:2::2",
    "2001:0DB8:0001:0002:ffff::",
    "2001:db8:1:2:0:0:0:9",
    "2001:db8:1:2::abcd",
    "2001:db8:1:2:3:4::5",
  ]) {
    assert.equal(limitKeyIp(same), key, same);
  }
  assert.notEqual(limitKeyIp("2001:db8:1:3::1"), key, "別の /64 は別に数える");
  assert.equal(limitKeyIp("2001:db8::1"), "2001:db8:0:0::/64", "省略した 0 を補う");
  assert.equal(limitKeyIp("2001::1:2:3:4:5"), "2001:0:0:1::/64", "省略した 0 のあとのまとまりも /64 に入る");
  assert.equal(limitKeyIp("::1"), "0:0:0:0::/64");
});

test("IPv4（IPv6 に入れた形を含む）は、アドレスごとに数える", () => {
  assert.equal(limitKeyIp("203.0.113.1"), "203.0.113.1");
  assert.equal(limitKeyIp("::ffff:203.0.113.1"), "203.0.113.1");
  assert.equal(limitKeyIp("unknown"), "unknown", "読めない値はそのまま（ひとまとめに数える）");
});

test("送るたびに変わらない間隔（数）を決めた制限は、何回目でも同じだけ空ける", () => {
  const fixed: Limit = { windowSec: 3600, max: 5, minGapSec: 30 };
  for (const count of [1, 4]) {
    const row = { count, windowStart: 0, lastAt: 100 * S };
    assert.deepEqual(judge(row, fixed, 130 * S - 1), { ok: false, reason: "gap", retryAfterSec: 1 }, `${count} 回`);
    assert.deepEqual(judge(row, fixed, 130 * S), { ok: true }, `${count} 回`);
  }
});

test("IPv6 の形でない値は、/64 にまとめず、そのまま数える（別の送り元を 1 つにまとめない）", () => {
  for (const [ip, why] of [
    ["g001:db8:1:2:0:0:0:1", "先頭に 16 進でない文字"],
    ["2001:db8:1:2:0:0:0:g", "最後に 16 進でない文字"],
    ["1::2::3", "省略が 2 か所"],
    ["1:2:3", "まとまりが足りない"],
    ["1:2:3:4:5:6:7:8:9", "まとまりが多い"],
    ["1:2:3:4:5:6:7:8::", "省略する余地が無い"],
    ["1:2:3:4:5:6:7:", "空のまとまり"],
    ["12345:2:3:4:5:6:7:8", "5 桁のまとまり"],
    ["x::ffff:203.0.113.1", "IPv6 に入れた IPv4 の前に余分な文字"],
    ["::ffff:203.0.113.1x", "IPv6 に入れた IPv4 の後ろに余分な文字"],
  ] as const) {
    assert.equal(limitKeyIp(ip), ip, why);
  }
});

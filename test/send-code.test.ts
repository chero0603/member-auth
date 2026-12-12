// 確認コードの送信と回数制限（README「確認コードの再送」）。回数の記録（D1）と送信（メール・SMS）、時刻を差し替える
import assert from "node:assert/strict";
import { type TestContext, test } from "node:test";
import { judge, judgeAll, type Limit, type ThrottleRow, type Verdict } from "../src/domain/throttle.ts";
import {
  emailWait,
  phoneWait,
  resendNotice,
  sendEmailCode,
  sendError,
  sendSmsCode,
} from "../src/usecases/send-code.ts";
import { T0 } from "./helpers.ts";

/**
 * 回数の記録（src/infra/db/throttle.ts）の代わり。D1 の代わりに Map に持ち、時刻は Date.now（テストで進める）。
 * 制限をまとめて確かめ、どれも制限内なら、どの記録にも 1 回分を足す（最初に送ってから窓の長さがたっていれば数え直す）
 */
function memoryThrottle() {
  const rows = new Map<string, ThrottleRow>();
  const check = (key: string, limit: Limit) => judge(rows.get(key) ?? null, limit, Date.now());
  return {
    async take(checks: readonly { key: string; limit: Limit }[]): Promise<Verdict> {
      const v = judgeAll(checks.map(({ key, limit }) => check(key, limit)));
      if (!v.ok) return v;
      const now = Date.now();
      for (const { key, limit } of checks) {
        const row = rows.get(key);
        rows.set(
          key,
          !row || now - row.windowStart >= limit.windowSec * 1000
            ? { count: 1, windowStart: now, lastAt: now }
            : { count: row.count + 1, windowStart: row.windowStart, lastAt: now },
        );
      }
      return { ok: true };
    },
    async waitSec(key: string, limit: Limit) {
      const v = check(key, limit);
      return v.ok ? 0 : v.retryAfterSec;
    },
  };
}

/** 2026-12-11 09:00（日本時間）から始め、送った宛先を控える。at(秒) で、始めてからその秒数の時刻にする */
function setup(t: TestContext) {
  t.mock.timers.enable({ apis: ["Date"], now: T0 });
  const outbox: string[] = [];
  return {
    store: memoryThrottle(),
    outbox,
    send: (to: string) => async () => {
      outbox.push(to);
    },
    at: (sec: number) => t.mock.timers.setTime(T0 + sec * 1000),
  };
}

/** 再送の間隔（30 秒 → 60 秒 → 120 秒 → 120 秒）どおりに 5 回送る時刻（秒） */
const FIVE_SENDS = [0, 30, 90, 210, 330];

const EMAIL = "taro@example.jp";
const PHONE = "+819012345678";
const IP = "203.0.113.1";

test("最初は送る。送ったばかりで押し直したときは送らず、前のコードを使ってもらう（赤いエラーにしない）", async (t) => {
  const { store, outbox, send } = setup(t);
  const first = await sendEmailCode(store, EMAIL, IP, send(EMAIL), "失敗", "entered");
  assert.deepEqual(first, { kind: "sent" });
  assert.equal(resendNotice(first), "コードを再送しました。");

  const again = await sendEmailCode(store, EMAIL, IP, send(EMAIL), "失敗", "entered");
  assert.deepEqual(again, { kind: "recent" });
  assert.equal(sendError(again), null);
  assert.match(resendNotice(again) ?? "", /少し前に送ったコードがまだ使えます/);
  assert.equal(outbox.length, 1);
});

test("再送の間隔は 30 秒 → 60 秒 → 120 秒と延び、以降は 120 秒", async (t) => {
  const { store, outbox, send, at } = setup(t);
  const sendNow = () => sendEmailCode(store, EMAIL, IP, send(EMAIL), "失敗", "entered");
  await sendNow();
  const steps: [number, "recent" | "sent"][] = [
    [29, "recent"],
    [30, "sent"],
    [89, "recent"],
    [90, "sent"],
    [209, "recent"],
    [210, "sent"],
    [329, "recent"],
    [330, "sent"],
  ];
  for (const [sec, kind] of steps) {
    at(sec);
    assert.equal((await sendNow()).kind, kind, `${sec} 秒`);
  }
  assert.equal(outbox.length, 5);
});

test("同じメールアドレスへは 1 時間に 5 回まで。上限に達したら再開できる時刻を案内する", async (t) => {
  const { store, outbox, send, at } = setup(t);
  const sendNow = () => sendEmailCode(store, EMAIL, IP, send(EMAIL), "失敗", "entered");
  for (const sec of FIVE_SENDS) {
    at(sec);
    assert.equal((await sendNow()).kind, "sent");
  }
  at(450);
  const over = await sendNow();
  assert.equal(sendError(over), "送信回数の上限に達しました。10:00以降にお試しください。");
  assert.equal(resendNotice(over), null);
  assert.equal(outbox.length, 5);

  at(3600); // 最初に送ってから 1 時間（10:00）
  assert.equal((await sendNow()).kind, "sent");
});

test("同じ IP アドレスからは、宛先を変えても 1 時間に 30 回まで", async (t) => {
  const { store, outbox, send } = setup(t);
  for (let i = 0; i < 30; i++) {
    const to = `user${i}@example.jp`;
    assert.equal((await sendEmailCode(store, to, IP, send(to), "失敗", "entered")).kind, "sent");
  }
  const over = await sendEmailCode(store, "user30@example.jp", IP, send("user30@example.jp"), "失敗", "entered");
  assert.equal(over.kind, "error");
  assert.equal(outbox.length, 30);
  assert.equal(
    (await sendEmailCode(store, "user30@example.jp", "203.0.113.2", send("user30@example.jp"), "失敗", "entered")).kind,
    "sent",
  );
});

test("メールを送れなかったら、画面で知らせ、渡された見出しでログに出す", async (t) => {
  const { store } = setup(t);
  const log = t.mock.method(console, "error", () => {});
  const r = await sendEmailCode(
    store,
    EMAIL,
    IP,
    async () => {
      throw new Error("SES が応答しない");
    },
    "コード送信に失敗しました",
    "entered",
  );
  assert.equal(sendError(r), "コードを送れませんでした。メールアドレスを確かめて、もう一度お試しください。");
  assert.equal(log.mock.calls[0]?.arguments[0], "コード送信に失敗しました");
});

test("SMS を送れなかったら、画面で知らせ、ログに出す", async (t) => {
  const { store } = setup(t);
  const log = t.mock.method(console, "error", () => {});
  const r = await sendSmsCode(
    store,
    PHONE,
    IP,
    async () => {
      throw new Error("SMS の送信サービスが応答しない");
    },
    "entered",
  );
  assert.equal(sendError(r), "コードを送れませんでした。電話番号を確かめて、もう一度お試しください。");
  assert.equal(log.mock.calls[0]?.arguments[0], "SMS の送信に失敗しました");
});

test("登録済みの宛先（本人確認など）に送れなかったら、宛先は直せないので、時間をおいてもらう", async (t) => {
  const { store } = setup(t);
  t.mock.method(console, "error", () => {});
  const fail = async () => {
    throw new Error("送信サービスが応答しない");
  };
  const mail = await sendEmailCode(store, EMAIL, IP, fail, "コード送信に失敗しました", "registered");
  assert.equal(sendError(mail), "コードを送れませんでした。時間をおいて、もう一度お試しください。");
  const sms = await sendSmsCode(store, PHONE, IP, fail, "registered");
  assert.equal(sendError(sms), "コードを送れませんでした。時間をおいて、もう一度お試しください。");
});

test("SMS も、同じ IP アドレスからは番号を変えても 1 時間に 30 通まで", async (t) => {
  const { store, outbox, send } = setup(t);
  const phone = (i: number) => `+8190${String(10000000 + i)}`;
  for (let i = 0; i < 30; i++)
    assert.equal((await sendSmsCode(store, phone(i), IP, send(phone(i)), "entered")).kind, "sent");
  assert.equal((await sendSmsCode(store, phone(30), IP, send(phone(30)), "entered")).kind, "error");
  assert.equal(outbox.length, 30);
  assert.equal((await sendSmsCode(store, phone(30), "203.0.113.2", send(phone(30)), "entered")).kind, "sent");
});

test("再送ボタンには、次に送れるまでの秒数を出す", async (t) => {
  const { store, send, at } = setup(t);
  assert.equal(await emailWait(store, EMAIL), 0);
  await sendEmailCode(store, EMAIL, IP, send(EMAIL), "失敗", "entered");
  assert.equal(await emailWait(store, EMAIL), 30);
  at(10);
  assert.equal(await emailWait(store, EMAIL), 20);

  await sendSmsCode(store, PHONE, IP, send(PHONE), "entered");
  assert.equal(await phoneWait(store, PHONE), 30);
});

test("SMS は同じ番号へ 1 時間に 5 通まで、1 日に 10 通まで", async (t) => {
  const { store, outbox, send, at } = setup(t);
  const sendNow = () => sendSmsCode(store, PHONE, IP, send(PHONE), "entered");
  for (const hour of [0, 3600]) {
    for (const sec of FIVE_SENDS) {
      at(hour + sec);
      assert.equal((await sendNow()).kind, "sent");
    }
    at(hour + 450);
    assert.equal((await sendNow()).kind, "error", `${hour / 3600 + 1} 時間目の 6 通目`);
  }
  assert.equal(outbox.length, 10);
  // 10:07:30。1 時間の上限（11:00 に外れる）と 1 日の上限（明日 09:00 に外れる）の両方にかかっているときは、
  // どちらも外れる時刻で案内する
  assert.equal(sendError(await sendNow()), "送信回数の上限に達しました。明日 09:00以降にお試しください。");

  at(7200); // 11:00。1 時間の上限は外れたが、1 日の上限が残る
  assert.equal(sendError(await sendNow()), "送信回数の上限に達しました。明日 09:00以降にお試しください。");
  assert.equal(await phoneWait(store, PHONE), 24 * 3600 - 7200);
  assert.equal(outbox.length, 10);
});

test("登録されていない番号には SMS を送らないが、画面の応答は登録済みの番号と同じにする", async (t) => {
  const { store, outbox, send } = setup(t);
  const notRegistered = async () => false;
  assert.deepEqual(await sendSmsCode(store, PHONE, IP, send(PHONE), "entered", notRegistered), { kind: "sent" });
  assert.deepEqual(await sendSmsCode(store, PHONE, IP, send(PHONE), "entered", notRegistered), { kind: "recent" });
  assert.equal(outbox.length, 0);

  const registered = async () => true;
  assert.deepEqual(await sendSmsCode(store, "+819011112222", IP, send("+819011112222"), "entered", registered), {
    kind: "sent",
  });
  assert.deepEqual(outbox, ["+819011112222"]);
});

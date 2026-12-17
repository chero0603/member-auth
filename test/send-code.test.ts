// 確認コードの送信と回数制限（docs/rules.md「確認コードの再送」）。回数の記録（D1）と送信（メール）、時刻を差し替える
import type { Metric } from "../src/domain/code-outcome.ts";
import { createLogger } from "../src/infra/log.ts";
import assert from "node:assert/strict";
import { type DecisionContext, decision as test } from "./decision.ts";
import { emailWait, resendNotice, sendEmailCode, sendError } from "../src/usecases/send-code.ts";
import { memoryThrottle, T0 } from "./helpers.ts";

/** 2026-12-11 09:00（日本時間）から始め、送った宛先を控える。at(秒) で、始めてからその秒数の時刻にする */
function setup(t: DecisionContext) {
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
/** 結果を数えないテストに渡す（数え方は下の「送信の結果を…」と test/security-metrics.test.ts で確かめる） */
const uncounted = () => {};
const IP = "203.0.113.1";

test("最初は送る。送ったばかりで押し直したときは送らず、前のコードを使ってもらう（赤いエラーにしない）", async (t) => {
  const { store, outbox, send } = setup(t);
  const first = await sendEmailCode(store, EMAIL, IP, send(EMAIL), createLogger("http").emit, "entered", uncounted);
  assert.deepEqual(first, { kind: "sent" });
  assert.equal(resendNotice(first), "コードを再送しました。");

  const again = await sendEmailCode(store, EMAIL, IP, send(EMAIL), createLogger("http").emit, "entered", uncounted);
  assert.deepEqual(again, { kind: "recent" });
  assert.equal(sendError(again), null);
  assert.match(resendNotice(again) ?? "", /少し前に送ったコードがまだ使えます/);
  assert.equal(outbox.length, 1);
});

test("再送の間隔は 30 秒 → 60 秒 → 120 秒と延び、以降は 120 秒", async (t) => {
  const { store, outbox, send, at } = setup(t);
  const sendNow = () => sendEmailCode(store, EMAIL, IP, send(EMAIL), createLogger("http").emit, "entered", uncounted);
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
    assert.equal((await sendNow())?.kind, kind, `${sec} 秒`);
  }
  assert.equal(outbox.length, 5);
});

test("同じメールアドレスへは 1 時間に 5 回まで。上限に達したら再開できる時刻を案内する", async (t) => {
  const { store, outbox, send, at } = setup(t);
  const sendNow = () => sendEmailCode(store, EMAIL, IP, send(EMAIL), createLogger("http").emit, "entered", uncounted);
  for (const sec of FIVE_SENDS) {
    at(sec);
    assert.equal((await sendNow())?.kind, "sent");
  }
  at(450);
  const over = await sendNow();
  assert.equal(sendError(over), "送信回数の上限に達しました。10:00以降にお試しください。");
  assert.equal(resendNotice(over), null);
  assert.equal(outbox.length, 5);

  at(3600); // 最初に送ってから 1 時間（10:00）
  assert.equal((await sendNow())?.kind, "sent");
});

test("同じ IP アドレスからは、宛先を変えても 1 時間に 30 回まで", async (t) => {
  const { store, outbox, send } = setup(t);
  for (let i = 0; i < 30; i++) {
    const to = `user${i}@example.jp`;
    assert.equal(
      (await sendEmailCode(store, to, IP, send(to), createLogger("http").emit, "entered", uncounted))?.kind,
      "sent",
    );
  }
  const over = await sendEmailCode(
    store,
    "user30@example.jp",
    IP,
    send("user30@example.jp"),
    createLogger("http").emit,
    "entered",
    uncounted,
  );
  assert.equal(over?.kind, "error");
  assert.equal(outbox.length, 30);
  assert.equal(
    (
      await sendEmailCode(
        store,
        "user30@example.jp",
        "203.0.113.2",
        send("user30@example.jp"),
        createLogger("http").emit,
        "entered",
        uncounted,
      )
    )?.kind,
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
    createLogger("http").emit,
    "entered",
    uncounted,
  );
  assert.equal(sendError(r), "コードを送れませんでした。メールアドレスを確かめて、もう一度お試しください。");
  assert.ok(String(log.mock.calls[0]?.arguments[0]).includes("code.send_failed"));
});

test("登録済みの宛先（本人確認など）や再送で送れなかったら、宛先は確かめなくてよいので、時間をおいてもらう", async (t) => {
  const { store } = setup(t);
  t.mock.method(console, "error", () => {});
  const fail = async () => {
    throw new Error("送信サービスが応答しない");
  };
  const mail = await sendEmailCode(store, EMAIL, IP, fail, createLogger("http").emit, "known", uncounted);
  assert.equal(sendError(mail), "コードを送れませんでした。時間をおいて、もう一度お試しください。");
});

test("送信の結果を、送った・再送待ち・上限・送信の障害に分けて 1 回ずつ数える", async (t) => {
  const { store, send, at } = setup(t);
  t.mock.method(console, "error", () => {});
  const seen: string[] = [];
  const count = (m: Metric) => seen.push(`${m.operation} ${m.outcome}`);
  const sendNow = (s: () => Promise<void>) =>
    sendEmailCode(store, EMAIL, IP, s, createLogger("http").emit, "entered", count);
  for (const sec of FIVE_SENDS) {
    at(sec);
    await sendNow(send(EMAIL));
    if (sec === 0) await sendNow(send(EMAIL));
  }
  at(450);
  await sendNow(send(EMAIL));
  at(3600);
  await sendNow(async () => {
    throw new Error("SMTP が応答しない");
  });
  assert.deepEqual(seen, [
    "code.send sent",
    "code.send recent",
    ...Array<string>(4).fill("code.send sent"),
    "code.send limited",
    "code.send failed",
  ]);
});

test("回数の記録（D1）が障害なら、送信の障害として数えてから例外を伝える", async (t) => {
  const { send } = setup(t);
  const seen: string[] = [];
  const broken = {
    ...memoryThrottle(),
    take: async () => {
      throw new Error("D1 の障害");
    },
  };
  const r = sendEmailCode(broken, EMAIL, IP, send(EMAIL), createLogger("http").emit, "entered", (m: Metric) =>
    seen.push(`${m.operation} ${m.outcome}`),
  );
  await assert.rejects(r, /D1 の障害/);
  assert.deepEqual(seen, ["code.send failed"]);
});

test("再送ボタンには、次に送れるまでの秒数を出す", async (t) => {
  const { store, send, at } = setup(t);
  assert.equal(await emailWait(store, EMAIL), 0);
  await sendEmailCode(store, EMAIL, IP, send(EMAIL), createLogger("http").emit, "entered", uncounted);
  assert.equal(await emailWait(store, EMAIL), 30);
  at(10);
  assert.equal(await emailWait(store, EMAIL), 20);
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { enqueueMail, sendPendingMails } from "../src/infra/notification-outbox.ts";
import { memoryD1 } from "./d1.ts";

test("通知メールは一時的な送信失敗後も永続化され、再試行で送信済みになる", async (t) => {
  t.mock.method(console, "error", () => {});
  const { db, binding } = memoryD1();
  const now = new Date("2026-12-17T00:00:00.000Z");
  const mail = {
    to: "taro@example.jp",
    subject: "会員情報を変更しました",
    text: "電話番号を変更しました。",
  };
  await enqueueMail(binding, mail, now);

  await sendPendingMails(
    binding,
    async () => {
      throw new Error("temporary failure");
    },
    now,
  );
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM "mailOutbox"').get()?.["n"], 1);

  const sent: string[] = [];
  await sendPendingMails(
    binding,
    async (queued) => {
      sent.push(queued.subject);
    },
    new Date(now.getTime() + 60_000),
  );
  assert.deepEqual(sent, [mail.subject]);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM "mailOutbox"').get()?.["n"], 0);
});

test("送信待ち通知は同時に処理しても同じ行を二重に取得しない", async () => {
  const { binding } = memoryD1();
  const mail = { to: "taro@example.jp", subject: "完了", text: "完了しました。" };
  await enqueueMail(binding, mail, new Date("2026-12-17T00:00:00.000Z"));

  const sent: string[] = [];
  await Promise.all([
    sendPendingMails(
      binding,
      async (queued) => {
        sent.push(queued.subject);
      },
      new Date("2026-12-17T00:00:01.000Z"),
    ),
    sendPendingMails(
      binding,
      async (queued) => {
        sent.push(queued.subject);
      },
      new Date("2026-12-17T00:00:01.000Z"),
    ),
  ]);
  assert.deepEqual(sent, [mail.subject]);
});

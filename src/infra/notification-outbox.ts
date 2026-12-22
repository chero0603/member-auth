import { createLogger, type Logger } from "./log.ts";
import type { Mail } from "../domain/mail.ts";
import { mailOutboxStore } from "./db/mail-outbox.ts";

const LEASE_MS = 10 * 60_000;
const BATCH_SIZE = 10;

/** メールを送信待ちとして永続化する */
export const enqueueMail = (db: D1Database, mail: Mail, now = new Date()) => mailOutboxStore(db).enqueue(mail, now);

/** 操作の前に通知を準備する。操作が成功して activateMail を呼ぶまで送信しない */
export const prepareMail = (db: D1Database, mail: Mail, now = new Date()) =>
  mailOutboxStore(db).enqueue(mail, now, "prepared");

/** 操作が成功した通知だけを送信対象にする */
export const activateMail = (db: D1Database, id: string, now = new Date()) => mailOutboxStore(db).activate(id, now);

type BackgroundTask = (task: Promise<unknown>) => void;

/** メールを送信待ちに保存し、すぐ送れる分をバックグラウンドで処理する */
export function notificationQueue(
  db: D1Database,
  send: (mail: Mail) => Promise<void>,
  waitUntil: BackgroundTask,
  log: Logger,
) {
  return async (mail: Mail) => {
    const child = log.background();
    try {
      await enqueueMail(db, mail);
    } catch {
      child.emit({ event: "notification.enqueue_failed" });
      child.finish();
      return;
    }
    waitUntil(dispatch(db, send, child));
  };
}

/** 送信待ちのメールを、バックグラウンドで送る（操作と同じトランザクションで送信待ちに入れたメール用） */
export const pendingMailSender =
  (db: D1Database, send: (mail: Mail) => Promise<void>, waitUntil: BackgroundTask, log: Logger) => () =>
    waitUntil(dispatch(db, send, log.background()));

export async function dispatch(db: D1Database, send: (mail: Mail) => Promise<void>, log: Logger) {
  try {
    await sendPendingMails(db, send, new Date(), log);
  } catch {
    log.emit({ event: "notification.dispatch_failed" });
  } finally {
    log.finish();
  }
}

/**
 * 送信待ちの通知を最大10通処理する。失敗した通知は間隔を延ばして再試行する。
 * 送信中の行はリースで確保し、Cron とリクエストが重なっても二重送信しない。
 */
export async function sendPendingMails(
  db: D1Database,
  send: (mail: Mail) => Promise<void>,
  now = new Date(),
  log = createLogger("cron"),
) {
  const store = mailOutboxStore(db);
  const lockedUntil = new Date(now.getTime() + LEASE_MS);
  const messages = await store.claimDue(now, lockedUntil, BATCH_SIZE);
  for (const message of messages) {
    try {
      await send({ to: message.to, subject: message.subject, text: message.text });
      await store.markSent(message.id, lockedUntil);
    } catch {
      const delaySec = Math.min(60 * 2 ** (message.attempts - 1), 3600);
      await store.retry(message.id, lockedUntil, new Date(now.getTime() + delaySec * 1000));
      log.emit({ event: "notification.retry" });
    }
  }
}

// 確認コードの送信と回数制限（README「再送の間隔」「送信回数の上限」）。
// 外部（回数の記録と実際の送信）は引数で受け取る。画面からの呼び出しは src/http/send-code.ts
import { sha256 } from "../domain/hash.ts";
import type { Limit, Verdict } from "../domain/throttle.ts";
import { hhmm } from "../domain/ua.ts";

// 確認コードの再送の間隔は、送るたびに延ばす（1回目の再送は30秒後、2回目は60秒後、それ以降は120秒後）。
// ふつうの再送は待たせず、連打だけを抑える。送信回数の上限（費用と迷惑の防止）は別に設ける。
const RESEND_GAPS = [30, 60, 120];
const OTP_EMAIL_LIMIT: Limit = { windowSec: 3600, max: 5, minGapSec: RESEND_GAPS };
const OTP_IP_LIMIT: Limit = { windowSec: 3600, max: 30 };
// SMS は1通ごとに費用がかかるため、1時間の上限に加えて1日の上限も設ける
const SMS_PHONE_LIMIT: Limit = { windowSec: 3600, max: 5, minGapSec: RESEND_GAPS };
const SMS_PHONE_DAY_LIMIT: Limit = { windowSec: 86400, max: 10 };
const SMS_IP_LIMIT: Limit = { windowSec: 3600, max: 30 };

/** 送信回数の記録（src/infra/db/throttle.ts） */
type ThrottleStore = {
  check(key: string, limit: Limit): Promise<Verdict>;
  record(key: string, limit: Limit): Promise<void>;
  waitSec(key: string, limit: Limit): Promise<number>;
};

/**
 * コード送信の結果
 *   sent:   送った
 *   recent: 少し前に送ったばかりなので送らなかった（前のコードがまだ使える）
 *   error:  送れなかった（回数の上限・送信の失敗）。画面に出す文
 */
export type SendResult = { kind: "sent" } | { kind: "recent" } | { kind: "error"; error: string };
const SENT: SendResult = { kind: "sent" };
export const sendError = (r: SendResult) => (r.kind === "error" ? r.error : null);
/** 再送ボタンを押したあとの案内 */
export const resendNotice = (r: SendResult) =>
  r.kind === "sent"
    ? "コードを再送しました。"
    : r.kind === "recent"
      ? "少し前に送ったコードがまだ使えます。届いていなければ、再送ボタンが押せるようになってからお試しください。"
      : null;

type Check = { key: string; limit: Limit };

/** 送り先ごと・IPアドレスごとの回数制限をまとめて確かめ、送れるなら記録する */
async function throttle(store: ThrottleStore, checks: Check[]): Promise<SendResult> {
  for (const { key, limit } of checks) {
    const v = await store.check(key, limit);
    if (v.ok) continue;
    if (v.reason === "gap") return { kind: "recent" };
    return { kind: "error", error: `送信回数の上限に達しました。${hhmm(v.retryAfterSec)}以降にお試しください。` };
  }
  for (const { key, limit } of checks) await store.record(key, limit);
  return SENT;
}

const emailKey = async (email: string) => `otp:email:${await sha256(email)}`;

/**
 * メールで確認コードを送る。回数制限はメールアドレスごと・IPアドレスごと。
 * failureLog は、送れなかったときにログに出す見出し
 */
export async function sendEmailCode(
  store: ThrottleStore,
  email: string,
  ip: string,
  send: () => Promise<unknown>,
  failureLog: string,
): Promise<SendResult> {
  const limited = await throttle(store, [
    { key: await emailKey(email), limit: OTP_EMAIL_LIMIT },
    { key: `otp:ip:${ip}`, limit: OTP_IP_LIMIT },
  ]);
  if (limited.kind !== "sent") return limited;
  try {
    await send();
  } catch (e) {
    console.error(failureLog, e);
    return { kind: "error", error: "コードを送れませんでした。メールアドレスを確かめて、もう一度お試しください。" };
  }
  return SENT;
}

/** そのメールアドレスに次のコードを送れるまでの秒数（再送ボタンに出す） */
export const emailWait = async (store: ThrottleStore, email: string) =>
  store.waitSec(await emailKey(email), OTP_EMAIL_LIMIT);

/**
 * SMS で確認コードを送る。回数制限は電話番号ごと（1時間・1日）・IPアドレスごと。
 * isRegistered を渡すと、登録されていない番号には送らない（費用と迷惑の防止。画面の応答は同じにする）
 */
export async function sendSmsCode(
  store: ThrottleStore,
  phone: string,
  ip: string,
  send: () => Promise<unknown>,
  isRegistered?: () => Promise<boolean>,
): Promise<SendResult> {
  const hash = await sha256(phone);
  const limited = await throttle(store, [
    { key: `sms:phone:${hash}`, limit: SMS_PHONE_LIMIT },
    { key: `sms:phone-day:${hash}`, limit: SMS_PHONE_DAY_LIMIT },
    { key: `sms:ip:${ip}`, limit: SMS_IP_LIMIT },
  ]);
  if (limited.kind !== "sent") return limited;
  if (isRegistered && !(await isRegistered())) return SENT;
  try {
    await send();
  } catch (e) {
    console.error("SMS の送信に失敗しました", e);
    return { kind: "error", error: "コードを送れませんでした。電話番号を確かめて、もう一度お試しください。" };
  }
  return SENT;
}

/** その電話番号に次のコードを送れるまでの秒数（再送ボタンに出す） */
export async function phoneWait(store: ThrottleStore, phone: string): Promise<number> {
  const hash = await sha256(phone);
  return Math.max(
    await store.waitSec(`sms:phone:${hash}`, SMS_PHONE_LIMIT),
    await store.waitSec(`sms:phone-day:${hash}`, SMS_PHONE_DAY_LIMIT),
  );
}

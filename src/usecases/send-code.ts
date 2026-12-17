// 確認コードの送信と回数制限（docs/rules.md「確認コードの再送」「送信回数の上限」）。
// 外部（回数の記録と実際の送信）は引数で受け取る。画面からの呼び出しは src/http/send-code.ts
import type { Emit } from "../domain/log.ts";
import type { Count } from "../domain/security-metrics.ts";
import { sha256 } from "../domain/hash.ts";
import type { Limit, Verdict } from "../domain/throttle.ts";
import { resumeTime } from "../domain/ua.ts";

// 確認コードの再送の間隔は、送るたびに延ばす（1回目の再送は30秒後、2回目は60秒後、それ以降は120秒後）。
// ふつうの再送は待たせず、連打だけを抑える。送信回数の上限（費用と迷惑の防止）は別に設ける。
const RESEND_GAPS = [30, 60, 120];
const OTP_EMAIL_LIMIT: Limit = { windowSec: 3600, max: 5, minGapSec: RESEND_GAPS };
const OTP_IP_LIMIT: Limit = { windowSec: 3600, max: 30 };

type Check = { key: string; limit: Limit };

/** 送信回数の記録（src/infra/db/throttle.ts） */
type ThrottleStore = {
  /** 制限をまとめて確かめ、どれも制限内なら 1 回分を記録する。判定と記録は分けずに行う（同時に来ても数え漏れない） */
  take(checks: readonly Check[]): Promise<Verdict>;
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

/** 送り先ごと・IPアドレスごとの回数制限をまとめて確かめ、送れるなら記録する */
async function throttle(store: ThrottleStore, checks: Check[]): Promise<SendResult> {
  const v = await store.take(checks);
  if (v.ok) return SENT;
  if (v.reason === "gap") return { kind: "recent" };
  return { kind: "error", error: `送信回数の上限に達しました。${resumeTime(v.retryAfterSec)}以降にお試しください。` };
}

const emailKey = async (email: string) => `otp:email:${await sha256(email)}`;

/**
 * 送り先の種類。entered は会員がこの画面で入力した宛先。known は、登録済みの宛先（本人確認）か、
 * すでにコードを送れた宛先（コードの入力画面からの再送）
 */
export type Destination = "entered" | "known";

/**
 * 送れなかったときの画面の文。入力した宛先なら、宛先を確かめてもらう。
 * known の宛先は、画面で直せないか、確かめる必要がないので、時間をおいてもらう
 */
const sendFailed = (to: Destination): SendResult => ({
  kind: "error",
  error:
    to === "entered"
      ? "コードを送れませんでした。メールアドレスを確かめて、もう一度お試しください。"
      : "コードを送れませんでした。時間をおいて、もう一度お試しください。",
});

/**
 * メールで確認コードを送る。回数制限はメールアドレスごと・IPアドレスごと。
 * to は送り先の種類（送れなかったときの画面の文が変わる）。結果は count で匿名に数える（成功も数え、率の分母にする）
 */
export async function sendEmailCode(
  store: ThrottleStore,
  email: string,
  ip: string,
  send: () => Promise<unknown>,
  emit: Emit,
  to: Destination,
  count: Count,
): Promise<SendResult> {
  const checks = [
    { key: await emailKey(email), limit: OTP_EMAIL_LIMIT },
    { key: `otp:ip:${ip}`, limit: OTP_IP_LIMIT },
  ];
  // 回数の記録（D1）が障害なら、依存先の障害として数えてから投げ直す
  const limited = await throttle(store, checks).catch((error: unknown) => {
    count({ operation: "code.send", outcome: "failed" });
    throw error;
  });
  if (limited.kind !== "sent") {
    count({ operation: "code.send", outcome: limited.kind === "recent" ? "recent" : "limited" });
    return limited;
  }
  try {
    await send();
  } catch {
    emit({ event: "code.send_failed" });
    count({ operation: "code.send", outcome: "failed" });
    return sendFailed(to);
  }
  count({ operation: "code.send", outcome: "sent" });
  return SENT;
}

/** そのメールアドレスに次のコードを送れるまでの秒数（再送ボタンに出す） */
export const emailWait = async (store: ThrottleStore, email: string) =>
  store.waitSec(await emailKey(email), OTP_EMAIL_LIMIT);

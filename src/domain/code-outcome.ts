// 確認コードの送信と照合の結果の分類（匿名の集計に使う。書き込みは src/infra/security-metrics.ts）。
// 会員・宛先・IP アドレスに結び付く値は持たない。分類できない結果は unknown にまとめる
import type { ActorType } from "./audit.ts";

/**
 * sent: 送った、recent: 少し前に送ったので送らなかった（再送待ち）、limited: 送信回数の上限、failed: 送信の障害
 */
type SendOutcome = "sent" | "recent" | "limited" | "failed";

/**
 * success: 正しいコード、mismatch: 違うコード、expired: 期限切れ、limited: 間違えすぎて使えない、failed: 処理の障害（5xx）、
 * unknown: そのほか（正しいコードのあとで、アドレスがほかの会員に使われていたなど）
 */
type VerifyOutcome = "success" | "mismatch" | "expired" | "limited" | "failed" | "unknown";

export type Metric =
  { operation: "code.send"; outcome: SendOutcome } | { operation: "code.verify"; outcome: VerifyOutcome };

/** 結果を 1 件数える（失敗しても例外を出さない） */
export type Count = (metric: Metric) => void;

/** 誰（会員・サービス管理者・事業者スタッフ）のコードかを決めて、結果を数える関数を返す。管理者への総当たりを会員の利用と分けて見るため */
export type CountFor = (role: ActorType) => Count;

// Better Auth の確認コードのエラー。SIGNUP_REQUIRED は、コードは正しく、会員を作るところで止めたとき（src/infra/auth.ts）
const VERIFY_CODES = new Map<string, VerifyOutcome>([
  ["SIGNUP_REQUIRED", "success"],
  ["INVALID_OTP", "mismatch"],
  ["OTP_EXPIRED", "expired"],
  ["TOO_MANY_ATTEMPTS", "limited"],
]);

/** コードを確かめた応答の状態コードとエラーのコードから、照合の結果を決める */
export function verifyOutcome(status: number, code: string | undefined): VerifyOutcome {
  if (status < 300) return "success";
  if (status >= 500) return "failed";
  return (code && VERIFY_CODES.get(code)) || "unknown";
}

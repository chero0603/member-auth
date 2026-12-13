// 新規登録の途中（README「会員は、必須の情報がそろって確かめられた時点で作る」）。
// メールのコードで本人を確かめた時点では会員を作らず、確かめたメールアドレスを期限つきで持つ。会員を作るのは登録の完了の処理だけ
import type { AppConfig } from "../config.ts";

/** 登録の途中の情報を持つ時間（秒） */
export const SIGNUP_TTL_SEC = 60 * 60;

/**
 * 登録の途中を指す Cookie を持つ時間（秒）。途中の情報より 1 日長くする。同じ長さにすると、期限が過ぎたときに
 * ブラウザが Cookie を捨て、期限が過ぎたことを知らせられない（Cookie はあるが情報が無い・期限切れ、で見分ける）
 */
export const SIGNUP_COOKIE_MAX_AGE_SEC = SIGNUP_TTL_SEC + 24 * 60 * 60;

/** 会員の作成を止めたときの誤りの code。画面はこれを受けて、登録の途中に回す */
export const SIGNUP_REQUIRED = "SIGNUP_REQUIRED";

/** 登録の完了の処理が会員を作るときの method（Better Auth の createUser に渡す source） */
export const SIGNUP_METHOD = "signup";

/** 登録の完了の時点で、同じメールアドレス・電話番号の会員がすでにいたときの誤りの code */
export const SIGNUP_EMAIL_TAKEN = "SIGNUP_EMAIL_TAKEN";
export const SIGNUP_PHONE_TAKEN = "SIGNUP_PHONE_TAKEN";

/**
 * 会員を作ってよいか（Better Auth の user.validateUserInfo）。止めるなら誤り、通すなら undefined。
 * メールのコードでのログインからは作らず、登録の途中に回す。LINE・Google での新規登録は、ここでは止めない
 */
export function signUpGate(source: { action: string; method: string }): { error: string } | undefined {
  return source.action === "create-user" && source.method === "email-otp" ? { error: SIGNUP_REQUIRED } : undefined;
}

/** 登録の途中の情報の期限 */
export const signUpExpiresAt = (now: Date) => new Date(now.getTime() + SIGNUP_TTL_SEC * 1000);

/** 登録の途中を指す Cookie の名前。HTTPS では __Host- を付ける */
export const signUpCookieName = (config: AppConfig) => (config.secure ? "__Host-signup" : "signup");

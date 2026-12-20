// 画面から Better Auth を呼ぶときの共通の処理（ヘッダー、応答の読み取り、エラーの文言）
import { z } from "zod";
import { verifyOutcome } from "../domain/code-outcome.ts";
import { regionLabel } from "../domain/ua.ts";
import type { C } from "./context.ts";

/**
 * Better Auth の応答の Set-Cookie を引き継いでリダイレクトする。
 * 別の Response を返すと、c に設定した Cookie と置き換わってしまうため c を通す。
 */
export function redirectWithCookies(c: C, location: string, from: Headers) {
  for (const cookie of from.getSetCookie()) c.header("set-cookie", cookie, { append: true });
  return c.redirect(location);
}

/** 画面から Better Auth を呼ぶときのヘッダー。通知メールの地域表示に使う位置情報を付ける */
export function authHeaders(c: C) {
  const headers = new Headers(c.req.raw.headers);
  // ヘッダーには ASCII しか入れられないため、エンコードして渡す（src/infra/auth.ts で戻す）
  headers.set("x-app-region", encodeURIComponent(regionLabel(c.req.raw.cf) ?? ""));
  return headers;
}

/** 応答の JSON をスキーマで検査する。JSON でないときや形が違うときは null */
async function readJson<T>(res: Response, schema: z.ZodType<T>): Promise<T | null> {
  const parsed = schema.safeParse(await res.json().catch(() => null));
  return parsed.success ? parsed.data : null;
}

/** Better Auth のエラー応答。項目ごとに、文字列でなければ無いものとして扱う */
const apiErrorBody = z.object({
  code: z.string().optional().catch(undefined),
  message: z.string().optional().catch(undefined),
});
export const apiError = async (res: Response) => (await readJson(res.clone(), apiErrorBody)) ?? {};

/**
 * 確認コードを Better Auth で確かめ（call）、結果を数える。応答と、エラーの本文（確かめられたときは空）を返す。
 * 応答の代わりに例外が出たとき（D1 の障害など）は、処理の障害として数えてから、そのまま投げる
 */
export async function checkCode(c: C, call: () => Promise<Response>) {
  let res: Response;
  try {
    res = await call();
  } catch (error) {
    c.var.count({ operation: "code.verify", outcome: "failed" });
    throw error;
  }
  const err = res.ok ? {} : await apiError(res);
  c.var.count({ operation: "code.verify", outcome: verifyOutcome(res.status, err.code) });
  return { res, err };
}

/** Better Auth がログインで作ったセッションのトークン（応答の JSON）。無ければ null */
const tokenBody = z.object({ token: z.string().min(1) });
export const sessionToken = async (res: Response) => (await readJson(res.clone(), tokenBody))?.token ?? null;

/** Better Auth が返す移動先（LINE・Google の画面）。失敗したときは null */
const redirectBody = z.object({ url: z.string().min(1) });
export const redirectUrl = async (res: Response) =>
  res.ok ? ((await readJson(res.clone(), redirectBody))?.url ?? null) : null;

// クエリや応答のコードで引くので、Object.prototype の名前（constructor など）が当たらないよう Map にする
const LOGIN_ERRORS = new Map(
  Object.entries({
    access_denied: "ログインがキャンセルされました。もう一度お試しください。",
    account_not_linked: "同じメールアドレスの会員情報がすでにあります。前回と同じ方法でログインしてください。",
    "account not linked": "同じメールアドレスの会員情報がすでにあります。前回と同じ方法でログインしてください。",
    account_already_linked_to_different_user: "このアカウントは、すでに別の会員情報で使われています。",
    unable_to_link_account: "ログイン方法を追加できませんでした。もう一度お試しください。",
    session_expired: "ログインの有効期限が切れました。もう一度ログインしてください。",
    // 新規登録の途中（src/features/signup）
    signup_expired: "会員登録の手続きの有効期限（1時間）が切れました。お手数ですが、もう一度はじめからお試しください。",
    signup_busy:
      "会員登録の処理がすでに進んでいたため、受け付けられませんでした。登録が済んでいれば、そのままログインできます。済んでいないときは、お手数ですが、もう一度はじめからお試しください。",
    signup_registered: "このメールアドレスは、すでに会員登録されています。メールアドレスでログインしてください。",
    signup_account_registered: "このアカウントは、すでに会員登録されています。そのままログインしてください。",
  }),
);
/** 利用を停止した会員が、本人を確かめた後にログインしようとした（Better Auth の admin プラグイン。docs/rules.md「会員の利用停止」） */
export const SUSPENDED = "BANNED_USER";

export const loginError = (code?: string | null) =>
  code ? (LOGIN_ERRORS.get(code) ?? "ログインできませんでした。もう一度お試しください。") : null;

const INVALID_OTP = "コードが違います。もう一度入力してください。";
const OTP_ERRORS = new Map(
  Object.entries({
    INVALID_OTP,
    TOO_MANY_ATTEMPTS: "3回間違えたため、このコードは使えなくなりました。コードを再送してください。",
    OTP_EXPIRED: "コードの有効期限（5分）が切れました。コードを再送してください。",
  }),
);
export const otpError = (code?: string) =>
  (code && OTP_ERRORS.get(code)) || "確認できませんでした。コードを再送してください。";

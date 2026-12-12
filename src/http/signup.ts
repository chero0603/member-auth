// 新規登録の途中（README「会員は、必須の情報がそろって確かめられた時点で作る」）。メールのコードで本人を確かめた時点では
// 会員を作らず、確かめたメールアドレスを 1 時間だけ D1 に置き、それを指す Cookie を渡す。Cookie の値は推測できない乱数で、
// D1 にはそのハッシュだけを置く。始めるのはログイン（src/features/login/email.ts）、続きは新規登録の画面（src/features/signup）
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { randomToken, sha256 } from "../domain/hash.ts";
import { SIGNUP_COOKIE_MAX_AGE_SEC, signUpCookieName, signUpExpiresAt } from "../domain/signup.ts";
import type { C } from "./context.ts";

/** 登録の途中の情報を作り、それを指す Cookie を渡す */
export async function startSignUp(c: C, email: string) {
  const token = randomToken();
  const now = new Date();
  await c.var.store.signUps.start(await sha256(token), email, now, signUpExpiresAt(now));
  setCookie(c, signUpCookieName(c.env.config), token, {
    httpOnly: true,
    secure: c.env.config.secure,
    sameSite: "Lax",
    path: "/",
    maxAge: SIGNUP_COOKIE_MAX_AGE_SEC,
  });
}

/**
 * 登録の途中の情報。none は Cookie が無い。expired は Cookie があっても、情報が無いか期限が過ぎている（完了・取り消しの
 * あとの Cookie を含む。そのときは情報と Cookie を消す）
 */
export type SignUp = { kind: "none" } | { kind: "expired" } | { kind: "active"; email: string; tokenHash: string };

export async function readSignUp(c: C): Promise<SignUp> {
  const token = getCookie(c, signUpCookieName(c.env.config));
  if (!token) return { kind: "none" };
  const tokenHash = await sha256(token);
  const found = await c.var.store.signUps.find(tokenHash);
  if (found && found.expiresAt.getTime() > Date.now()) return { kind: "active", email: found.email, tokenHash };
  await endSignUp(c, tokenHash);
  return { kind: "expired" };
}

/** 登録の途中の情報と Cookie を消す（完了・取り消し・期限切れ） */
export async function endSignUp(c: C, tokenHash: string) {
  await c.var.store.signUps.remove(tokenHash);
  deleteCookie(c, signUpCookieName(c.env.config), { path: "/", secure: c.env.config.secure });
}

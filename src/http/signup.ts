// 新規登録の途中（docs/rules.md「会員は、必須の情報がそろって確かめられた時点で作る」）。本人を確かめた時点では会員を作らず、
// 確かめた情報を 1 時間だけ D1 に置き、それを指す Cookie を渡す。Cookie の値は推測できない乱数で、D1 にはそのハッシュだけを置く。
// 始めるのはメールのコードでのログイン（src/features/login/email.ts）と、LINE・Google のコールバック（src/infra/social-signup.ts）。
// 続きは新規登録の画面（src/features/signup）
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { randomToken, sha256 } from "../domain/hash.ts";
import { SIGNUP_COOKIE_MAX_AGE_SEC, type SignUpData, signUpCookieName, signUpExpiresAt } from "../domain/signup.ts";
import type { C } from "./context.ts";
import { cookieOptions } from "./cookies.ts";

/** 登録の途中の情報を作り、それを指す Cookie を渡す */
export async function startSignUp(c: C, data: SignUpData) {
  const token = randomToken();
  const now = new Date();
  await c.var.store.signUps.start(await sha256(token), data, now, signUpExpiresAt(now));
  setCookie(c, signUpCookieName(c.env.config), token, cookieOptions(c.env.config, SIGNUP_COOKIE_MAX_AGE_SEC));
}

/**
 * 登録の途中の情報。none は Cookie が無い。expired は Cookie があっても、情報が無いか期限が過ぎている（取り消しの
 * あとの Cookie を含む。そのときは情報と Cookie を消す）。busy は、登録を完了する処理が受け付けて、まだ済んでいない。done は、この登録が済んだ
 * （完了しても Cookie は消さず、受け付けた印を Cookie より長く残すので、別のタブに残った画面からの操作も、どの登録のものか見分けられる）
 */
export type SignUp =
  | { kind: "none" }
  | { kind: "expired" }
  | { kind: "busy" }
  | { kind: "done" }
  | { kind: "active"; data: SignUpData; tokenHash: string; expiresAt: Date };

export async function readSignUp(c: C): Promise<SignUp> {
  const token = getCookie(c, signUpCookieName(c.env.config));
  if (!token) return { kind: "none" };
  const tokenHash = await sha256(token);
  const found = await c.var.store.signUps.find(tokenHash);
  if (found?.claimed) return { kind: found.done ? "done" : "busy" };
  if (found?.data && found.expiresAt.getTime() > Date.now()) {
    return { kind: "active", data: found.data, tokenHash, expiresAt: found.expiresAt };
  }
  // 読んだときに無ければ、消しに行かない（登録を完了する処理が、このあと戻すことがある）。期限の直前に受け取られていれば busy
  if (found) return { kind: (await cancelSignUp(c, tokenHash)) ? "expired" : "busy" };
  forgetCookie(c);
  return { kind: "expired" };
}

/** 登録の途中の情報を書き換える（期限はそのまま） */
export const saveSignUp = (c: C, tokenHash: string, data: SignUpData) =>
  c.var.store.signUps.save(tokenHash, data, new Date());

const forgetCookie = (c: C) => deleteCookie(c, signUpCookieName(c.env.config), cookieOptions(c.env.config));

/** 登録の途中の情報と Cookie を消す（取り消し）。登録を完了する処理が先に受け付けていれば、どちらも残して false */
export async function cancelSignUp(c: C, tokenHash: string): Promise<boolean> {
  if ((await c.var.store.signUps.cancel(tokenHash)) === "busy") return false;
  forgetCookie(c);
  return true;
}

/** 受け取った（claim）登録の途中の情報と Cookie を消す（ほかで登録が済んでいて、この登録は続けられない） */
export async function discardSignUp(c: C, tokenHash: string) {
  await c.var.store.signUps.discard(tokenHash);
  forgetCookie(c);
}

/**
 * ログイン中に、登録の処理が先に受け付けていた操作（「登録をやめる」や送り直し）を断るときの行き先。その登録が済んでいれば
 * 会員になったことを、まだなら処理が進んでいることを、マイページで伝える
 */
export const refusedSignUpPath = async (c: C) =>
  (await readSignUp(c)).kind === "done" ? "/mypage?done=registered" : "/mypage?error=signup_busy";

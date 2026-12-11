// 確認コードの入力のあいだ、送り先などを署名付き Cookie で覚えておく（10分）
import { deleteCookie } from "hono/cookie";
import { isEmail } from "../domain/email.ts";
import { normalizePhone } from "../domain/phone.ts";
import type { C } from "./context.ts";

const codeCookieOpts = (c: C) =>
  ({ httpOnly: true, secure: c.env.config.secure, sameSite: "Lax", path: "/", maxAge: 600 }) as const;

export const setCodeCookie = (c: C, name: string, value: string) =>
  c.var.cookies.set(c, name, value, codeCookieOpts(c));

/** 覚えておいたメールアドレス。無いときや形式が違うときは null */
export async function cookieEmail(c: C, name: string): Promise<string | null> {
  const value = await c.var.cookies.get(c, name);
  return value !== null && isEmail(value) ? value : null;
}

/** 覚えておいた電話番号。無いときや日本の携帯電話番号でないときは null */
export async function cookiePhone(c: C, name: string): Promise<string | null> {
  const value = await c.var.cookies.get(c, name);
  return value !== null ? normalizePhone(value) : null;
}

export const clearCookie = (c: C, name: string) => deleteCookie(c, name, { path: "/", secure: c.env.config.secure });

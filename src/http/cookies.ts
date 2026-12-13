import type { Context } from "hono";
import { getCookie, setCookie } from "hono/cookie";
import type { CookieOptions } from "hono/utils/cookie";
import type { AppConfig } from "../config.ts";
import { seal, unseal } from "../domain/seal.ts";

/**
 * アプリが置く Cookie の属性（docs/security.md「登録・認証の守り」(3)）。HttpOnly・SameSite=Lax・Path=/ で、https では Secure を付ける。
 * maxAge は秒。消すときは省く
 */
export const cookieOptions = (config: AppConfig, maxAge?: number): CookieOptions => ({
  httpOnly: true,
  secure: config.secure,
  sameSite: "Lax",
  path: "/",
  ...(maxAge === undefined ? {} : { maxAge }),
});

/**
 * 暗号化した Cookie の読み書き（src/domain/seal.ts。中身は利用者にも読めず、書き換えると読めない）。送り先のメールアドレスなど、
 * 画面をまたいで覚える値を置く。鍵はこの中に閉じ込め、画面の処理には渡さない（src/app.ts が作る）
 */
export const sealedCookies = (secret: string) => ({
  /** 暗号文が正しいときだけ値を返す */
  get: async (c: Context, name: string) => {
    const value = getCookie(c, name);
    return value ? unseal(secret, name, value) : null;
  },
  set: async (c: Context, name: string, value: string, opts: CookieOptions) =>
    setCookie(c, name, await seal(secret, name, value), opts),
});

export type SealedCookies = ReturnType<typeof sealedCookies>;

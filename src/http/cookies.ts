import type { Context } from "hono";
import { getCookie, setCookie } from "hono/cookie";
import type { CookieOptions } from "hono/utils/cookie";
import { seal, unseal } from "../domain/seal.ts";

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

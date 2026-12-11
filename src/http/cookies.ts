import type { Context } from "hono";
import { getSignedCookie, setSignedCookie } from "hono/cookie";
import type { CookieOptions } from "hono/utils/cookie";

/** 署名付き Cookie の読み書き。鍵はこの中に閉じ込め、画面の処理には渡さない（src/app.ts が作る） */
export const signedCookies = (secret: string) => ({
  /** 署名が正しいときだけ値を返す */
  get: async (c: Context, name: string) => {
    const value = await getSignedCookie(c, secret, name);
    return typeof value === "string" ? value : null;
  },
  set: (c: Context, name: string, value: string, opts: CookieOptions) => setSignedCookie(c, name, value, secret, opts),
});

export type SignedCookies = ReturnType<typeof signedCookies>;

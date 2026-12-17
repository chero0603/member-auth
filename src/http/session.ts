// ログイン中の会員と、重要操作の前の本人確認（docs/rules.md「10分ルール」）
import { z } from "zod";
import { FRESH_AGE_SEC, isFresh } from "../domain/session.ts";
import { clearCookie } from "./code-cookies.ts";
import type { C, Session } from "./context.ts";
import { cookieOptions } from "./cookies.ts";

/** ログイン中の会員。同じリクエストの中では1回だけ読む（会員登録の手続きの確認でも使うため） */
export async function getSession(c: C): Promise<Session | null> {
  const cached = c.get("session");
  if (cached !== undefined) return cached;
  const s = await c.get("auth").api.getSession({ headers: c.req.raw.headers });
  c.set("session", s);
  return s;
}

// ---------- 再認証（重要操作の前の本人確認） ----------
// 続きの操作（intent）を読むのは本人確認の画面（src/features/reauth）だけだが、Cookie の形と戻り先の一覧は
// 書く側の requireFresh（各機能から呼ぶ）と同じものでなければならないので、ここにまとめて置く

const INTENT_COOKIE = "reauth_intent";
const intentSchema = z.object({
  ret: z.string(),
  purpose: z.string(),
  uid: z.string(),
  sid: z.string(),
  exp: z.number(),
});
type Intent = z.infer<typeof intentSchema>;

/** 戻り先として受け付けるパス（オープンリダイレクト防止） */
const RETURN_PATHS = [
  /^\/link\/(line|google)$/,
  /^\/unlink\/(line|google)$/,
  /^\/passkeys\/add$/,
  /^\/passkeys\/[A-Za-z0-9_-]+\/delete$/,
  /^\/email\/change$/,
  /^\/phone\/change$/,
  /^\/profile$/,
  /^\/mypage\?edit=customer#customer$/,
  /^\/onboarding$/,
  /^\/account\/delete$/,
];

export async function readIntent(c: C): Promise<Intent | null> {
  const raw = await c.var.cookies.get(c, INTENT_COOKIE);
  if (typeof raw !== "string") return null;
  try {
    const parsed = intentSchema.safeParse(JSON.parse(raw));
    if (!parsed.success) return null;
    const intent = parsed.data;
    if (intent.exp < Date.now() || !RETURN_PATHS.some((r) => r.test(intent.ret))) return null;
    return intent;
  } catch {
    return null;
  }
}

/**
 * 重要操作の入口。ログインから10分以内ならセッションを返す。
 * 過ぎていれば続きの操作を Cookie に保存し、本人確認画面へ転送する。
 */
export async function requireFresh(c: C, ret: string, purpose: string): Promise<Session | Response> {
  const s = await getSession(c);
  if (!s) return c.redirect("/");
  if (isFresh(s.session.createdAt)) return s;
  const intent: Intent = { ret, purpose, uid: s.user.id, sid: s.session.id, exp: Date.now() + FRESH_AGE_SEC * 1000 };
  await c.var.cookies.set(c, INTENT_COOKIE, JSON.stringify(intent), cookieOptions(c.env.config, FRESH_AGE_SEC));
  return c.redirect("/reauth");
}

export const clearIntent = (c: C) => clearCookie(c, INTENT_COOKIE);

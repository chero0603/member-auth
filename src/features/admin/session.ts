// 管理画面の入口の確認。どの画面も、ここを通ってから管理の操作に進む
import type { Context } from "hono";
import { adminStep } from "../../domain/admin.ts";
import { isFresh } from "../../domain/session.ts";
import type { AppEnv, C } from "../../http/context.ts";

export const adminSession = (c: C) => c.var.adminAuth.api.getSession({ headers: c.req.raw.headers });
type AdminSession = NonNullable<Awaited<ReturnType<typeof adminSession>>>;

/** パスキーの確認のあとに戻る先として受け付けるパス（オープンリダイレクト防止） */
export const adminReturnPath = (path: string | undefined) =>
  path && /^\/admin(\/[a-z]+)*$/.test(path) ? path : "/admin";

/**
 * パスキーまで確かめた管理者だけを通す。足りなければ、ログインかパスキーの確認へ回す。
 * fresh なら、最後の確認から 10 分以内であることも求める（過ぎていれば、確認のあと next に戻る）
 */
export async function requireAdmin(
  c: Context<AppEnv>,
  { fresh = false, next = "/admin" } = {},
): Promise<AdminSession | Response> {
  const current = await adminSession(c);
  const step = adminStep(current);
  if (!current || step === "login") return c.redirect("/admin/login");
  if (step === "passkey" || (fresh && !isFresh(current.session.createdAt)))
    return c.redirect(`/admin/passkey?next=${next}`);
  return current;
}

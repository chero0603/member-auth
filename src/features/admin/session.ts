// 管理画面の入口の確認。どの画面も、ここを通ってから管理の操作に進む
import type { Context } from "hono";
import { adminStep } from "../../domain/admin.ts";
import { isFresh } from "../../domain/session.ts";
import type { AppEnv, C } from "../../http/context.ts";

export const adminSession = (c: C) => c.var.adminAuth.api.getSession({ headers: c.req.raw.headers });
type AdminSession = NonNullable<Awaited<ReturnType<typeof adminSession>>>;

/** ログインのあとに戻る先として受け付けるパス（オープンリダイレクト防止） */
export const adminReturnPath = (path: string | undefined) =>
  path && /^\/admin(\/[A-Za-z0-9-]+)*$/.test(path) ? path : "/admin";

/**
 * パスキーでログインした管理者だけを通す。足りなければ、ログインかパスキーの登録へ回す。
 * fresh なら、最後の確認から 10 分以内であることも求める（過ぎていれば、ログイン画面で確かめ直して next に戻る）
 */
export async function requireAdmin(
  c: Context<AppEnv>,
  { fresh = false, next = "/admin" } = {},
): Promise<AdminSession | Response> {
  const current = await adminSession(c);
  const step = adminStep(current);
  if (step === "passkey") return c.redirect("/admin/passkey");
  if (!current || step === "login" || (fresh && !isFresh(current.session.createdAt)))
    return c.redirect(`/admin/login?next=${next}`);
  return current;
}

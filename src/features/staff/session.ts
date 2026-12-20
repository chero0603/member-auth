// 事業者スタッフの画面の入口の確認。どの画面も、ここを通ってから進む
import type { Context } from "hono";
import { isFresh } from "../../domain/session.ts";
import type { AppEnv, C } from "../../http/context.ts";

const staffSession = (c: C) => c.var.staffAuth.api.getSession({ headers: c.req.raw.headers });
type StaffSession = NonNullable<Awaited<ReturnType<typeof staffSession>>>;

/** ログインのあとに戻る先として受け付けるパス（オープンリダイレクト防止） */
export const staffReturnPath = (path: string | undefined) =>
  path && /^\/staff(\/[a-z0-9-]+)*$/.test(path) ? path : "/staff";

/** ログインしたスタッフだけを通す。fresh なら、ログインから 10 分以内であることも求める */
export async function requireStaff(
  c: Context<AppEnv>,
  { fresh = false, next = "/staff" } = {},
): Promise<StaffSession | Response> {
  const current = await staffSession(c);
  if (!current || (fresh && !isFresh(current.session.createdAt))) return c.redirect(`/staff/login?next=${next}`);
  return current;
}

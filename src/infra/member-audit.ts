// 会員本人のログインと設定の変更のうち Better Auth が行うものを、操作の記録に残すプラグイン（docs/rules.md
// 「会員の操作を記録し、マイページで見せる」）。成功した操作だけを残す。画面の処理だけで行う変更（メールアドレス・
// 電話番号）は、画面の処理が残す（src/http/actor.ts の recordMemberAction）
import type { BetterAuthPlugin } from "better-auth";
import { createAuthMiddleware, getSessionFromCtx, isAPIError } from "better-auth/api";
import type { MemberAction } from "../domain/audit.ts";
import type { Emit } from "../domain/log.ts";
import { providerSchema } from "../domain/member.ts";
import { deviceLabel } from "../domain/ua.ts";
import { auditLogStore } from "./db/audit-log.ts";

/**
 * ログイン中の会員が Better Auth の API で行う操作。ログアウトと退会は済むとセッションが無くなるので、どれも始める前に
 * 会員を控え、成功したら記録する
 */
const SESSION_ACTIONS = new Map<string, MemberAction>([
  ["/sign-out", "account.sign_out"],
  ["/revoke-other-sessions", "account.sign_out_others"],
  ["/passkey/verify-registration", "account.add_passkey"],
  ["/passkey/delete-passkey", "account.remove_passkey"],
  ["/delete-user", "account.delete"],
]);

/** LINE・Google の追加（コールバックでログイン方法を作る）と解除。ログイン方法を作り・消す API と、残す操作 */
const ACCOUNT_ACTIONS = {
  create: { path: "/callback/:id", line: "account.link_line", google: "account.link_google" },
  delete: { path: "/unlink-account", line: "account.unlink_line", google: "account.unlink_google" },
} as const satisfies Record<"create" | "delete", { path: string } & Record<"line" | "google", MemberAction>>;

const isSessionAction = (ctx: { path?: string }) => SESSION_ACTIONS.has(ctx.path ?? "");

export function memberAudit(DB: D1Database, emit: Emit) {
  const record = (action: MemberAction, userId: string, userAgent: string | null | undefined) =>
    auditLogStore(DB).recordMember(action, userId, deviceLabel(userAgent), emit);
  // 操作を始めた会員の ID。キーは、Better Auth が要求ごとに作り、前と後のフックに同じものを渡す文脈。
  // 同時に来たほかの要求と取り違えず、要求が終われば消える
  const acting = new WeakMap<object, string>();
  const accountHook =
    (change: keyof typeof ACCOUNT_ACTIONS) =>
    async (
      account: { providerId: string; userId: string },
      context: { path?: string; headers?: Headers | undefined } | null,
    ) => {
      const provider = providerSchema.safeParse(account.providerId);
      const actions = ACCOUNT_ACTIONS[change];
      if (context?.path === actions.path && provider.success)
        await record(actions[provider.data], account.userId, context.headers?.get("user-agent"));
    };

  return {
    id: "member-audit",
    hooks: {
      before: [
        {
          matcher: isSessionAction,
          handler: createAuthMiddleware(async (ctx) => {
            const current = await getSessionFromCtx(ctx);
            if (current) acting.set(ctx.context, current.user.id);
          }),
        },
      ],
      after: [
        {
          matcher: isSessionAction,
          handler: createAuthMiddleware(async (ctx) => {
            const action = SESSION_ACTIONS.get(ctx.path);
            const userId = acting.get(ctx.context);
            if (action && userId && !isAPIError(ctx.context.returned))
              await record(action, userId, ctx.headers?.get("user-agent"));
          }),
        },
      ],
    },
    init: () => ({
      options: {
        databaseHooks: {
          // ログイン（メールのコード・LINE・Google・パスキー・新規登録の完了・本人確認）。セッションの延長は作り直さないので残らない
          session: { create: { after: (session) => record("account.sign_in", session.userId, session.userAgent) } },
          account: { create: { after: accountHook("create") }, delete: { after: accountHook("delete") } },
        },
      },
    }),
  } satisfies BetterAuthPlugin;
}

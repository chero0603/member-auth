// 会員本人のログインと設定の変更のうち Better Auth が行うものを、操作の記録に残すプラグイン（docs/rules.md
// 「会員の操作を記録し、マイページで見せる」）。成功した操作だけを残す。画面の処理だけで行う変更（メールアドレス・
// 電話番号）は、画面の処理が残す（src/http/actor.ts の recordMemberAction）
import type { BetterAuthPlugin } from "better-auth";
import { createAuthMiddleware, getSessionFromCtx, isAPIError } from "better-auth/api";
import { z } from "zod";
import type { MemberAction } from "../domain/audit.ts";
import type { Emit } from "../domain/log.ts";
import { providerSchema } from "../domain/member.ts";
import { deviceLabel } from "../domain/ua.ts";
import { auditLogStore } from "./db/audit-log.ts";
import { SIGNUP_COMPLETE_PATH } from "./signup-completion.ts";

/**
 * ログイン中の会員が Better Auth の API で行う操作。ログアウトと退会は済むとセッションが無くなるので、どれも始める前に
 * 会員を控え、成功したら記録する。1 つのセッションを消す API（REVOKE_SESSION）は、消すセッションで決まる
 */
const SESSION_ACTIONS = new Map<string, MemberAction[]>([
  ["/sign-out", ["account.sign_out"]],
  ["/revoke-other-sessions", ["account.sign_out_others"]],
  // この端末を含む、すべての端末
  ["/revoke-sessions", ["account.sign_out_others", "account.sign_out"]],
  ["/passkey/verify-registration", ["account.add_passkey"]],
  ["/passkey/delete-passkey", ["account.remove_passkey"]],
  ["/delete-user", ["account.delete"]],
]);
const REVOKE_SESSION = "/revoke-session";
const revokeBody = z.object({ token: z.string() });
/** 成功の応答のうち、何もしなかったもの（消せなかったセッションなど） */
const notDone = z.object({ status: z.literal(false) });

/**
 * LINE・Google のログイン方法を作った・消したときに残す操作。作るのは、新規登録の完了（会員の作成。ログインとして残る）の
 * ほかはすべて追加（マイページからの追加、ログインのときの自動のつなぎ込み、ID トークンでの追加）。消すのは解除の API
 * だけを解除とする（退会でも消えるが、残すのは退会）
 */
const ACCOUNT_ACTIONS = {
  create: { line: "account.link_line", google: "account.link_google" },
  delete: { line: "account.unlink_line", google: "account.unlink_google" },
} as const satisfies Record<"create" | "delete", Record<"line" | "google", MemberAction>>;
const isAccountChange = (change: keyof typeof ACCOUNT_ACTIONS, path: string) =>
  change === "create" ? path !== SIGNUP_COMPLETE_PATH : path === "/unlink-account";

const isSessionAction = (ctx: { path?: string }) => SESSION_ACTIONS.has(ctx.path ?? "") || ctx.path === REVOKE_SESSION;

/** 1 つのセッションを消すとき、消えるセッションで決まる操作。本人のものでなければ、成功と答えても何も消さない */
async function revokeActions(
  body: unknown,
  current: { userId: string; token: string },
  ownerOf: (token: string) => Promise<string | undefined>,
): Promise<MemberAction[]> {
  const parsed = revokeBody.safeParse(body);
  if (!parsed.success) return [];
  if (parsed.data.token === current.token) return ["account.sign_out"];
  return (await ownerOf(parsed.data.token)) === current.userId ? ["account.sign_out_others"] : [];
}

export function memberAudit(DB: D1Database, emit: Emit) {
  const record = (action: MemberAction, userId: string, userAgent: string | null | undefined) =>
    auditLogStore(DB).recordMember(action, userId, deviceLabel(userAgent), emit);
  // 操作を始めた会員の ID と、成功したら残す操作。キーは、Better Auth が要求ごとに作り、前と後のフックに同じものを渡す文脈。
  // 同時に来たほかの要求と取り違えず、要求が終われば消える
  const acting = new WeakMap<object, { userId: string; actions: MemberAction[] }>();
  const accountHook =
    (change: keyof typeof ACCOUNT_ACTIONS) =>
    async (
      account: { providerId: string; userId: string },
      context: { path?: string; headers?: Headers | undefined } | null,
    ) => {
      const provider = providerSchema.safeParse(account.providerId);
      if (context?.path && isAccountChange(change, context.path) && provider.success)
        await record(ACCOUNT_ACTIONS[change][provider.data], account.userId, context.headers?.get("user-agent"));
    };

  return {
    id: "member-audit",
    hooks: {
      before: [
        {
          matcher: isSessionAction,
          handler: createAuthMiddleware(async (ctx) => {
            const current = await getSessionFromCtx(ctx);
            if (!current) return;
            const userId = current.user.id;
            const actions =
              ctx.path === REVOKE_SESSION
                ? await revokeActions(
                    ctx.body,
                    { userId, token: current.session.token },
                    async (token) => (await ctx.context.internalAdapter.findSession(token))?.session.userId,
                  )
                : (SESSION_ACTIONS.get(ctx.path) ?? []);
            acting.set(ctx.context, { userId, actions });
          }),
        },
      ],
      after: [
        {
          matcher: isSessionAction,
          handler: createAuthMiddleware(async (ctx) => {
            const planned = acting.get(ctx.context);
            const { returned } = ctx.context;
            if (!planned || isAPIError(returned) || notDone.safeParse(returned).success) return;
            for (const action of planned.actions) await record(action, planned.userId, ctx.headers?.get("user-agent"));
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

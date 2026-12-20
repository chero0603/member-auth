// サービス管理者の認証（Better Auth）。会員の認証（auth.ts）とは、テーブル・Cookie・API の経路を分ける。
// メールのコードのあと、パスキーまで確かめたセッションだけが管理の操作をできる（src/domain/admin.ts の adminStep）
import { connect } from "cloudflare:sockets";
import { betterAuth, type BetterAuthOptions } from "better-auth";
import { APIError, createAuthMiddleware, getSessionFromCtx } from "better-auth/api";
import { emailOTP } from "better-auth/plugins/email-otp";
import { passkey } from "@better-auth/passkey";
import { z } from "zod";
import type { Bindings } from "../config.ts";
import { adminStep } from "../domain/admin.ts";
import { otpMail } from "../domain/mail.ts";
import { FRESH_AGE_SEC } from "../domain/session.ts";
import { adminStore } from "./db/admins.ts";
import type { Logger } from "./log.ts";
import { sendCodeMail } from "./mail.ts";
import { adminModels, adminPasskeySchema } from "./schema.ts";

const SESSION_SEC = 12 * 60 * 60;
const VERIFY_PASSKEY = "/passkey/verify-authentication";

type AuthContext = Parameters<typeof getSessionFromCtx>[0];

/** 今のセッション。追加した列も含めて形を確かめる */
const currentSchema = z.object({
  user: z.object({ id: z.string(), disabledAt: z.date().nullish() }),
  session: z.object({ token: z.string(), createdAt: z.date(), passkeyVerified: z.boolean() }),
});
async function currentSession(ctx: AuthContext) {
  const current = await getSessionFromCtx(ctx);
  return current ? currentSchema.parse(current) : null;
}

/** パスキーの API を、メールのコードで確かめた本人だけに開く */
const passkeyGuards = (DB: D1Database) =>
  ({
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        if (!ctx.path.startsWith("/passkey/")) return;
        const current = await currentSession(ctx);
        if (!current || adminStep(current) === "login") throw new APIError("UNAUTHORIZED");
        // 2 つ目以降の登録を許すと、メールのコードだけで新しいパスキーを足して、確認をすり抜けられる
        const registering = ctx.path.endsWith("-registration") || ctx.path.endsWith("-register-options");
        if (registering && (await adminStore(DB).passkeyCount(current.user.id)) > 0) throw new APIError("FORBIDDEN");
      }),
    },
    databaseHooks: {
      session: {
        create: {
          // パスキーで確かめたら、メールのコードで確かめた本人の新しいセッションに置き換える
          before: async (session, ctx) => {
            if (ctx?.path !== VERIFY_PASSKEY) return;
            const current = await currentSession(ctx);
            if (current?.user.id !== session.userId) throw new APIError("UNAUTHORIZED");
            await ctx.context.internalAdapter.deleteSession(current.session.token);
            return { data: { ...session, passkeyVerified: true } };
          },
        },
      },
    },
  }) satisfies Pick<BetterAuthOptions, "hooks" | "databaseHooks">;

export function createAdminAuth(
  { DB, config, secrets }: Pick<Bindings, "DB" | "config" | "secrets">,
  executionCtx: Pick<ExecutionContext, "waitUntil">,
  log: Logger,
) {
  const appName = `${config.appName} 管理画面`;
  const origin = new URL(config.baseUrl).origin;

  const { api, handler } = betterAuth({
    ...adminModels,
    logger: { disabled: true },
    appName,
    baseURL: config.baseUrl,
    basePath: "/admin/api/auth",
    secret: secrets.authSecret,
    database: DB,
    telemetry: { enabled: false },
    trustedOrigins: [origin],
    onAPIError: { throw: true },
    rateLimit: { enabled: true, storage: "database", window: 60, max: 60 },
    session: {
      ...adminModels.session,
      expiresIn: SESSION_SEC,
      disableSessionRefresh: true,
      freshAge: FRESH_AGE_SEC,
    },
    advanced: {
      cookiePrefix: "admin",
      useSecureCookies: config.secure,
      ipAddress: { ipAddressHeaders: ["cf-connecting-ip"] },
      backgroundTasks: { handler: (p: Promise<unknown>) => executionCtx.waitUntil(p) },
    },
    ...passkeyGuards(DB),
    plugins: [
      emailOTP({
        otpLength: 6,
        expiresIn: 300,
        allowedAttempts: 3,
        storeOTP: "hashed",
        disableSignUp: true,
        // 送信は応答の後に行う。待つと、応答の速さと失敗の表示から、管理者のアドレスかどうかが分かるため
        async sendVerificationOTP({ email, otp, type }) {
          const child = log.background();
          await sendCodeMail(config, secrets, otpMail({ ...config, appName }, email, otp, type), connect)
            .catch(() => child.emit({ event: "code.send_failed" }))
            .finally(() => child.finish());
        },
      }),
      passkey({
        schema: adminPasskeySchema,
        rpID: new URL(config.baseUrl).hostname,
        rpName: appName,
        origin,
        authenticatorSelection: { residentKey: "required", userVerification: "required" },
      }),
    ],
  });
  return {
    api,
    handler: async (request: Request) => {
      try {
        return await handler(request);
      } catch {
        return new Response(null, { status: 500, statusText: "Internal Server Error" });
      }
    },
  };
}

export type AdminAuth = ReturnType<typeof createAdminAuth>;

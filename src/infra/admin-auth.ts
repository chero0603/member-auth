// サービス管理者の認証（Better Auth）。会員の認証（auth.ts）とは、テーブル・Cookie・API の経路を分ける。
// ログインはパスキーだけで行い、メールのコードは、パスキーを登録するときの本人確認にだけ使う。
// 管理の操作ができるのは、パスキーでのログインだけ（src/domain/admin.ts の adminStep）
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
import { adminModels, adminTables } from "./schema.ts";

const SESSION_SEC = 12 * 60 * 60;
const VERIFY_REGISTRATION = "/passkey/verify-registration";

type AuthContext = Parameters<typeof getSessionFromCtx>[0];

/** 今のセッション。追加した列も含めて形を確かめる */
const currentSchema = z.object({
  user: z.object({ id: z.string(), disabledAt: z.date().nullish() }),
  session: z.object({ token: z.string(), createdAt: z.date(), passkeyId: z.string().nullish() }),
});
/** パスキーでのログインの本文のうち、使ったパスキーを引く項目 */
const verifiedSchema = z.object({ response: z.object({ id: z.string() }) });
async function currentSession(ctx: AuthContext) {
  const current = await getSessionFromCtx(ctx);
  return current ? currentSchema.parse(current) : null;
}

/** パスキーの登録はメールのコードで確かめた本人だけに開き、ログインは使ったパスキーに結び付ける */
const passkeyGuards = (DB: D1Database) =>
  ({
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        if (ctx.path !== "/passkey/generate-register-options" && ctx.path !== VERIFY_REGISTRATION) return;
        const current = await currentSession(ctx);
        if (!current || adminStep(current) !== "passkey") throw new APIError("UNAUTHORIZED");
        // 登録と同時にログインさせない（新しいログインができると、登録のあとの確かめをすり抜ける）
        const withSession = z.object({ createSession: z.unknown() }).safeParse(ctx.body).data?.createSession;
        if (withSession || (await adminStore(DB).hasPasskey(current.user.id))) throw new APIError("FORBIDDEN");
      }),
      after: createAuthMiddleware(async (ctx) => {
        if (ctx.path !== VERIFY_REGISTRATION) return;
        const passkey = z.object({ id: z.string() }).safeParse(ctx.context.returned);
        if (!passkey.success) return;
        // 登録しているあいだに、停止・やり直し・取り消しでログインが消されていれば、登録も取り消す
        const token = (await currentSession(ctx))?.session.token ?? "";
        if (await adminStore(DB).dropPasskeyUnlessSignedIn(passkey.data.id, token)) throw new APIError("UNAUTHORIZED");
      }),
    },
    databaseHooks: {
      session: {
        create: {
          // 確かめているあいだにパスキーが消されていれば、外部キーの制約でセッションを作れない
          before: async (session, ctx) => {
            if (ctx?.path !== "/passkey/verify-authentication") return;
            const { response } = verifiedSchema.parse(ctx.body);
            const passkeyId = await adminStore(DB).activePasskeyId(session.userId, response.id);
            if (!passkeyId) throw new APIError("UNAUTHORIZED");
            const current = await currentSession(ctx);
            if (current) await ctx.context.internalAdapter.deleteSession(current.session.token);
            return { data: { ...session, passkeyId } };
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
        rpID: new URL(config.baseUrl).hostname,
        rpName: appName,
        origin,
        authenticatorSelection: { residentKey: "required", userVerification: "required" },
      }),
      adminTables,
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

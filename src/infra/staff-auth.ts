// 事業者スタッフの認証（Better Auth）。会員（auth.ts）・サービス管理者（admin-auth.ts）とは、テーブル・Cookie・API の経路を分ける。
// ログインはメールのコードかパスキー。事業者・所属・招待は organization プラグインの標準の機能を使い、
// 事業者を作るのと代表者を招待するのは、サービス管理者だけ（src/infra/db/tenants.ts）
import { connect } from "cloudflare:sockets";
import { betterAuth } from "better-auth";
import { APIError } from "better-auth/api";
import { emailOTP } from "better-auth/plugins/email-otp";
import { organization } from "better-auth/plugins/organization";
import { passkey } from "@better-auth/passkey";
import type { Bindings } from "../config.ts";
import { otpMail } from "../domain/mail.ts";
import { FRESH_AGE_SEC } from "../domain/session.ts";
import { TENANT_INVITE_DAYS } from "../domain/tenant.ts";
import type { Logger } from "./log.ts";
import { sendCodeMail } from "./mail.ts";
import { staffModels, staffTables, tenantSchema } from "./schema.ts";

export function createStaffAuth(
  { DB, config, secrets }: Pick<Bindings, "DB" | "config" | "secrets">,
  executionCtx: Pick<ExecutionContext, "waitUntil">,
  log: Logger,
) {
  const appName = `${config.appName} 事業者`;
  const origin = new URL(config.baseUrl).origin;

  const { api, handler } = betterAuth({
    ...staffModels,
    logger: { disabled: true },
    appName,
    baseURL: config.baseUrl,
    basePath: "/staff/api/auth",
    secret: secrets.authSecret,
    database: DB,
    telemetry: { enabled: false },
    trustedOrigins: [origin],
    onAPIError: { throw: true },
    rateLimit: { enabled: true, storage: "database", window: 60, max: 60 },
    session: { ...staffModels.session, freshAge: FRESH_AGE_SEC },
    advanced: {
      cookiePrefix: "staff",
      useSecureCookies: config.secure,
      ipAddress: { ipAddressHeaders: ["cf-connecting-ip"] },
      backgroundTasks: { handler: (p: Promise<unknown>) => executionCtx.waitUntil(p) },
    },
    plugins: [
      emailOTP({
        otpLength: 6,
        expiresIn: 300,
        allowedAttempts: 3,
        storeOTP: "hashed",
        // 送信は応答の後に行う。待つと、応答の速さと失敗の表示から、スタッフのアドレスかどうかが分かるため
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
      organization({
        schema: tenantSchema,
        allowUserToCreateOrganization: false,
        disableOrganizationDeletion: true,
        invitationExpiresIn: TENANT_INVITE_DAYS * 24 * 60 * 60,
        requireEmailVerificationOnInvitation: true,
        // cancelPendingInvitationsOnReInvite は付けない: 既定のまま、招待中の人への招待し直しを断る。
        // 付けると前の招待が役割を確かめずに取り消されるため（features/staff/tenant.ts で先に取り消しを求める）

        organizationHooks: {
          // 停止中の事業者の招待では、参加できない
          beforeAcceptInvitation: async ({ organization: tenant }) => {
            if (tenant["disabledAt"]) throw new APIError("FORBIDDEN");
          },
        },
      }),
      staffTables,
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

export type StaffAuth = ReturnType<typeof createStaffAuth>;

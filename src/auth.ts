// 認証設定（Better Auth）。リクエストごとに作る。
import { betterAuth } from "better-auth";
import { APIError, createAuthMiddleware, getSessionFromCtx } from "better-auth/api";
import { emailOTP } from "better-auth/plugins/email-otp";
import { phoneNumber } from "better-auth/plugins/phone-number";
import { passkey } from "@better-auth/passkey";
import type { Env } from "./env.ts";
import { appTables } from "./schema.ts";
import { isPlaceholderEmail, mailEnabled, newDeviceMail, otpMail, sendMail } from "./mail.ts";
import { deviceLabel, formatJst, regionLabel } from "./ua.ts";
import { hit, sha256 } from "./throttle.ts";
import { isJpMobileE164 } from "./phone.ts";
import { otpSms, sendSms } from "./sms.ts";

/** 重要操作を受け付ける、ログインからの時間（秒） */
export const FRESH_AGE_SEC = 600;
const DAY = 24 * 60 * 60;

/**
 * Better Auth 自身は「ログイン直後」を確かめない API のうち、再認証の対象にするもの。
 * unlink-account・delete-user・passkey の登録は freshAge で Better Auth が確かめる。
 */
const FRESH_ONLY_PATHS = new Set([
  "/link-social",
  "/passkey/delete-passkey",
  "/change-email",
  "/email-otp/request-email-change",
  "/email-otp/change-email",
]);

/** 画面（Hono 側）から呼ぶだけにして、/api/auth/* では直接受け付けない API */
const DISABLED_PATHS = [
  "/email-otp/send-verification-otp",
  "/sign-in/email-otp",
  "/email-otp/request-email-change",
  "/email-otp/change-email",
  "/email-otp/verify-email",
  "/email-otp/check-verification-otp",
  "/email-otp/request-password-reset",
  "/forget-password/email-otp",
  "/email-otp/reset-password",
  "/change-email",
  // 電話番号（SMS）。送信の回数制限・番号の確認・本人確認（10分ルール）を画面側でかけるため閉じる
  "/phone-number/send-otp",
  "/phone-number/verify",
  "/sign-in/phone-number",
  "/phone-number/request-password-reset",
  "/phone-number/reset-password",
];

export const isSecure = (env: Env) => env.BASE_URL.startsWith("https://");
export const deviceCookieName = (env: Env) => (isSecure(env) ? "__Host-mdev" : "mdev");

export const isFresh = (createdAt: Date | string, now = Date.now()) =>
  now - new Date(createdAt).getTime() < FRESH_AGE_SEC * 1000;

export const providersEnabled = (env: Env) => ({
  line: Boolean(env.LINE_CHANNEL_ID && env.LINE_CHANNEL_SECRET),
  google: Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET),
});

export function createAuth(env: Env, executionCtx?: Pick<ExecutionContext, "waitUntil">) {
  const enabled = providersEnabled(env);

  return betterAuth({
    appName: env.APP_NAME,
    baseURL: env.BASE_URL,
    secret: env.BETTER_AUTH_SECRET,
    database: env.DB,
    telemetry: { enabled: false },
    trustedOrigins: [new URL(env.BASE_URL).origin],
    disabledPaths: DISABLED_PATHS,

    socialProviders: {
      ...(enabled.line
        ? {
            line: {
              clientId: env.LINE_CHANNEL_ID!,
              clientSecret: env.LINE_CHANNEL_SECRET!,
              // 新規登録はログイン画面のボタン（requestSignUp: true）からだけ受け付ける
              disableImplicitSignUp: true,
              // LINE からはメールアドレスを受け取らない（email 権限の申請も不要）。
              // LINE のメールアドレスは「未確認」扱いになり、同じアドレスでメールのコードで
              // ログインされると Better Auth が LINE の連携を消してしまうため。
              // メールアドレスはマイページで確認コードを使って登録してもらう。
              disableDefaultScope: true,
              scope: ["openid", "profile"],
              mapProfileToUser: (profile) => ({
                email: `line-${profile.sub}@noemail.invalid`,
                emailVerified: false,
              }),
            },
          }
        : {}),
      ...(enabled.google
        ? {
            google: {
              clientId: env.GOOGLE_CLIENT_ID!,
              clientSecret: env.GOOGLE_CLIENT_SECRET!,
              disableImplicitSignUp: true,
              prompt: "select_account" as const,
            },
          }
        : {}),
    },

    account: {
      encryptOAuthTokens: true,
      accountLinking: {
        enabled: true,
        // Google は信頼済みに含めない。含めると Google が「メール未確認」と返したアカウントでも
        // 同じメールアドレスの会員に自動で追加され、他人のアドレスで作った Google アカウントで
        // 乗っ取れてしまうため。含めなければ、Google がメール確認済み（email_verified）と返し、
        // かつ相手の会員のメールアドレスも確認済みの場合だけ自動で追加される（Better Auth の既定動作）。
        // LINE は会員ごとの内部用アドレスしか持たないので、メールアドレスで別の会員に
        // つながることはない。LINE のアドレスは常に「未確認」なので、マイページからの
        // 追加登録を通すために信頼済みに含める。
        trustedProviders: ["line"],
        // マイページからの追加登録は、メールアドレスが違っていても受け付ける
        allowDifferentEmails: true,
        // 最後のログイン方法を外せないことは、画面側で「ほかのログイン方法が残るか」で確かめる
        allowUnlinkingAll: true,
      },
    },

    session: {
      expiresIn: 60 * DAY,
      updateAge: DAY,
      freshAge: FRESH_AGE_SEC,
    },

    user: { deleteUser: { enabled: true } },

    // OAuth の途中で失敗したときの戻り先（errorCallbackURL がない場合）
    onAPIError: { errorURL: `${env.BASE_URL}/` },

    rateLimit: {
      enabled: true,
      storage: "database",
      window: 60,
      max: 60,
    },

    advanced: {
      useSecureCookies: isSecure(env),
      ipAddress: { ipAddressHeaders: ["cf-connecting-ip"] },
      ...(executionCtx ? { backgroundTasks: { handler: (p: Promise<unknown>) => executionCtx.waitUntil(p) } } : {}),
    },

    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        if (!FRESH_ONLY_PATHS.has(ctx.path)) return;
        const current = await getSessionFromCtx(ctx);
        if (current && !isFresh(current.session.createdAt)) {
          throw new APIError("FORBIDDEN", { code: "SESSION_NOT_FRESH", message: "Session is not fresh" });
        }
      }),
      after: createAuthMiddleware(async (ctx) => {
        const created = ctx.context.newSession;
        // 新しくログインしたときだけ（セッションの延長では何もしない）
        if (!created || Date.now() - new Date(created.session.createdAt).getTime() > 60_000) return;
        const { user } = created;

        const cookieName = deviceCookieName(env);
        let deviceId = ctx.getCookie(cookieName);
        if (!deviceId || !/^[A-Za-z0-9_-]{32,64}$/.test(deviceId)) deviceId = randomToken();
        ctx.setCookie(cookieName, deviceId, {
          httpOnly: true,
          secure: isSecure(env),
          sameSite: "lax",
          path: "/",
          maxAge: 400 * DAY,
        });

        const hash = await sha256(deviceId);
        const label = deviceLabel(ctx.headers?.get("user-agent"));
        const now = new Date();
        const known = await env.DB.prepare('SELECT "id" FROM "knownDevice" WHERE "userId" = ? AND "deviceIdHash" = ?')
          .bind(user.id, hash)
          .first<{ id: string }>();
        if (known) {
          await env.DB.prepare('UPDATE "knownDevice" SET "lastSeenAt" = ?, "label" = ? WHERE "id" = ?')
            .bind(now.toISOString(), label, known.id)
            .run();
          return;
        }

        // その会員の最初の端末（会員登録したとき）は通知しない
        const seen = await env.DB.prepare('SELECT COUNT(*) AS "n" FROM "knownDevice" WHERE "userId" = ?')
          .bind(user.id)
          .first<{ n: number }>();
        const isSignUp = (seen?.n ?? 0) === 0;
        await env.DB.prepare(
          'INSERT INTO "knownDevice" ("id", "userId", "deviceIdHash", "label", "firstSeenAt", "lastSeenAt", "notifiedAt") VALUES (?, ?, ?, ?, ?, ?, ?)',
        )
          .bind(
            crypto.randomUUID(),
            user.id,
            hash,
            label,
            now.toISOString(),
            now.toISOString(),
            isSignUp ? null : now.toISOString(),
          )
          .run();
        if (isSignUp) return;

        if (mailEnabled(env) && user.emailVerified && !isPlaceholderEmail(user.email)) {
          const allowed = await hit(env.DB, `notify:${user.id}`, { windowSec: 3600, max: 3 });
          if (!allowed.ok) return;
          // Cloudflare の位置情報。画面側（Hono）から呼んだ場合はヘッダーで受け取る
          const region =
            regionLabel((ctx.request as { cf?: unknown } | undefined)?.cf) ??
            (ctx.request ? null : decodeRegion(ctx.headers?.get("x-app-region")));
          ctx.context.runInBackground(
            sendMail(env, newDeviceMail(env, user.email, formatJst(now), label, region)).catch((e) =>
              console.error("通知メールの送信に失敗しました", e),
            ),
          );
        }
      }),
    },

    plugins: [
      emailOTP({
        otpLength: 6,
        expiresIn: 300,
        allowedAttempts: 3,
        storeOTP: "hashed",
        changeEmail: { enabled: true },
        async sendVerificationOTP({ email, otp, type }) {
          await sendMail(env, otpMail(env, email, otp, type));
        },
      }),
      phoneNumber({
        otpLength: 6,
        expiresIn: 300,
        allowedAttempts: 3,
        // 日本の携帯電話番号だけ（src/phone.ts。SMS ポンピング対策）
        phoneNumberValidator: (phone) => isJpMobileE164(phone),
        async sendOTP({ phoneNumber: to, code }) {
          await sendSms(env, otpSms(env, to, code));
        },
        // 電話番号だけでの会員登録はしない（登録済みの番号でのログインだけ）。signUpOnVerification を指定しない
      }),
      passkey({
        rpID: new URL(env.BASE_URL).hostname,
        rpName: env.APP_NAME,
        origin: new URL(env.BASE_URL).origin,
        authenticatorSelection: { residentKey: "required", userVerification: "required" },
      }),
      appTables,
    ],
  });
}

export type Auth = ReturnType<typeof createAuth>;

function randomToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

function decodeRegion(value: string | null | undefined): string | null {
  if (!value) return null;
  try {
    return decodeURIComponent(value).slice(0, 40) || null;
  } catch {
    return null;
  }
}

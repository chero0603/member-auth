// 認証設定（Better Auth）。リクエストごとに作る。
import { connect } from "cloudflare:sockets";
import { betterAuth, type BetterAuthOptions } from "better-auth";
import { APIError, createAuthMiddleware, getSessionFromCtx } from "better-auth/api";
import { emailOTP } from "better-auth/plugins/email-otp";
import { phoneNumber } from "better-auth/plugins/phone-number";
import { passkey } from "@better-auth/passkey";
import type { Bindings } from "../config.ts";
import { isPlaceholderEmail } from "../domain/email.ts";
import { sha256 } from "../domain/hash.ts";
import { newDeviceMail, otpMail, type Mail } from "../domain/mail.ts";
import { mailEnabled } from "../domain/member.ts";
import { isJpMobileE164 } from "../domain/phone.ts";
import { deviceCookieName, FRESH_AGE_SEC, isFresh } from "../domain/session.ts";
import { deviceLabel, formatJst, regionLabel } from "../domain/ua.ts";
import { deviceStore } from "./db/devices.ts";
import { throttleStore } from "./db/throttle.ts";
import { sendCodeMail, sendMail } from "./mail.ts";
import { appTables } from "./schema.ts";
import { otpSms, sendSms } from "./sms.ts";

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

/** LINE・Google のログイン。鍵が設定されているものだけ使う */
function socialProviders(secrets: Bindings["secrets"]) {
  return {
    ...(secrets.line
      ? {
          line: {
            ...secrets.line,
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
    ...(secrets.google
      ? {
          google: {
            ...secrets.google,
            disableImplicitSignUp: true,
            prompt: "select_account" as const,
          },
        }
      : {}),
  } satisfies BetterAuthOptions["socialProviders"];
}

/** 認証の前後の処理: 重要な操作の前の確認（10分ルール）と、端末の記録・新しい端末の通知 */
function authHooks({ DB, config, secrets }: Bindings) {
  return {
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

      const cookieName = deviceCookieName(config);
      let deviceId = ctx.getCookie(cookieName);
      if (!deviceId || !/^[A-Za-z0-9_-]{32,64}$/.test(deviceId)) deviceId = randomToken();
      ctx.setCookie(cookieName, deviceId, {
        httpOnly: true,
        secure: config.secure,
        sameSite: "lax",
        path: "/",
        maxAge: 400 * DAY,
      });

      const hash = await sha256(deviceId);
      const label = deviceLabel(ctx.headers?.get("user-agent"));
      const now = new Date();
      const devices = deviceStore(DB);
      const known = await devices.find(user.id, hash);
      if (known) {
        await devices.touch(known, label, now);
        return;
      }

      // その会員の最初の端末（会員登録したとき）は通知しない
      const isSignUp = (await devices.count(user.id)) === 0;
      await devices.add(user.id, hash, label, now, !isSignUp);
      if (isSignUp) return;

      // Cloudflare の位置情報。画面側（Hono）から呼んだ場合はヘッダーで受け取る
      const region =
        regionLabel(ctx.request?.cf) ?? (ctx.request ? null : decodeRegion(ctx.headers?.get("x-app-region")));
      await notifyNewDevice(
        { DB, config, secrets },
        user,
        newDeviceMail(config, user.email, formatJst(now), label, region),
        (p) => ctx.context.runInBackground(p),
      );
    }),
  };
}

/** 新しい端末からのログインを、確認済みのメールアドレスに知らせる（会員ごとに1時間3通まで） */
async function notifyNewDevice(
  { DB, config, secrets }: Bindings,
  user: { id: string; email: string; emailVerified: boolean },
  mail: Mail,
  runInBackground: (p: Promise<unknown>) => void,
) {
  if (!mailEnabled(config) || !user.emailVerified || isPlaceholderEmail(user.email)) return;
  const allowed = await throttleStore(DB).take([{ key: `notify:${user.id}`, limit: { windowSec: 3600, max: 3 } }]);
  if (!allowed.ok) return;
  runInBackground(
    sendMail(config, secrets, mail, connect).catch((e) => console.error("通知メールの送信に失敗しました", e)),
  );
}

/** 確認コードの送信の Promise を控える（createAuth の sendCode が待つ）。渡した Promise をそのまま返す */
type TrackCode = (sending: Promise<void>) => Promise<void>;

function betterAuthFor(
  { DB, config, secrets }: Bindings,
  trackCode: TrackCode,
  executionCtx: Pick<ExecutionContext, "waitUntil">,
) {
  return betterAuth({
    appName: config.appName,
    baseURL: config.baseUrl,
    secret: secrets.authSecret,
    database: DB,
    telemetry: { enabled: false },
    trustedOrigins: [new URL(config.baseUrl).origin],
    disabledPaths: DISABLED_PATHS,
    socialProviders: socialProviders(secrets),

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
    onAPIError: { errorURL: `${config.baseUrl}/` },

    rateLimit: {
      enabled: true,
      storage: "database",
      window: 60,
      max: 60,
    },

    advanced: {
      useSecureCookies: config.secure,
      ipAddress: { ipAddressHeaders: ["cf-connecting-ip"] },
      // 送信などを待たずに応答する。電話番号でのログインは、これで送れなかったことを画面に出さない（src/http/send-code.ts）
      backgroundTasks: { handler: (p: Promise<unknown>) => executionCtx.waitUntil(p) },
    },

    hooks: authHooks({ DB, config, secrets }),

    plugins: [
      emailOTP({
        otpLength: 6,
        expiresIn: 300,
        allowedAttempts: 3,
        storeOTP: "hashed",
        changeEmail: { enabled: true },
        async sendVerificationOTP({ email, otp, type }) {
          await trackCode(sendCodeMail(config, secrets, otpMail(config, email, otp, type), connect));
        },
      }),
      phoneNumber({
        otpLength: 6,
        expiresIn: 300,
        allowedAttempts: 3,
        // 日本の携帯電話番号だけ（src/domain/phone.ts。SMS ポンピング対策）
        phoneNumberValidator: (phone) => isJpMobileE164(phone),
        async sendOTP({ phoneNumber: to, code }) {
          await trackCode(sendSms(config, otpSms(config, to, code)));
        },
        // 電話番号だけでの会員登録はしない（登録済みの番号でのログインだけ）。signUpOnVerification を指定しない
      }),
      passkey({
        rpID: new URL(config.baseUrl).hostname,
        rpName: config.appName,
        origin: new URL(config.baseUrl).origin,
        authenticatorSelection: { residentKey: "required", userVerification: "required" },
      }),
      appTables,
    ],
  });
}

/**
 * 画面の処理に渡す Better Auth。API とリクエストの処理と、確認コードの送信を待つ関数（sendCode）だけを返す。
 * Better Auth のインスタンスは options（秘密と D1）を持つので、そのまま渡すと console.log などで実行時に秘密が出る
 */
export function createAuth(bindings: Bindings, executionCtx: Pick<ExecutionContext, "waitUntil">) {
  const sending: Promise<void>[] = [];
  const { api, handler } = betterAuthFor(
    bindings,
    (p) => {
      sending.push(p);
      return p;
    },
    executionCtx,
  );
  return {
    api,
    handler,
    /**
     * 確認コードを送る API（sendVerificationOTP・requestEmailChangeEmailOTP・sendPhoneNumberOTP）を call で呼び、
     * コードの送信が終わるまで待つ。送れなければ、送信の例外を投げる。
     * Better Auth は送信をバックグラウンド（backgroundTasks）で動かし、失敗してもログに出すだけで、API の
     * 呼び出し元に返さない。
     * 送れなかったことを画面で知らせるため、送信の Promise を控えて待つ。送らない場合（ほかの会員が使っている
     * アドレスへの変更など）は、待たずに返る。この関数を通さずに API を呼ぶと、送れなかったことは呼び出し元に届かない
     */
    async sendCode(call: () => Promise<unknown>): Promise<void> {
      // 前の呼び出しで控えたまま残ったもの（call が例外を投げたとき、この関数を通さずに送ったとき）は待たない
      sending.length = 0;
      await call();
      await Promise.all(sending.splice(0));
    },
  };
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

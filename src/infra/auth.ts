// 認証設定（Better Auth）。リクエストごとに作る。
import { createLogger, type Logger } from "./log.ts";
import { connect } from "cloudflare:sockets";
import { betterAuth, type BetterAuthOptions } from "better-auth";
import { APIError, createAuthMiddleware, getOAuthState, getSessionFromCtx, isAPIError } from "better-auth/api";
import { admin } from "better-auth/plugins/admin";
import { emailOTP } from "better-auth/plugins/email-otp";
import { passkey } from "@better-auth/passkey";
import { z } from "zod";
import type { Bindings } from "../config.ts";
import { isPlaceholderEmail } from "../domain/email.ts";
import { randomToken, sha256 } from "../domain/hash.ts";
import { accountDeletedMail, memberChangedMail, newDeviceMail, otpMail, type Mail } from "../domain/mail.ts";
import { canUseEmailLogin, mailEnabled, providerSchema, SUSPENDED } from "../domain/member.ts";
import { deviceCookieName, FRESH_AGE_SEC, isFresh } from "../domain/session.ts";
import { signUpGate } from "../domain/signup.ts";
import { deviceLabel, formatJst, regionLabel } from "../domain/ua.ts";
import { deviceStore } from "./db/devices.ts";
import { memberStore } from "./db/members.ts";
import { userStore } from "./db/users.ts";
import { activateMail, prepareMail, dispatch } from "./notification-outbox.ts";
import { throttleStore } from "./db/throttle.ts";
import { DISABLED_PATHS } from "./disabled-paths.ts";
import { iconStore, type IconStore } from "./icons.ts";
import { sendCodeMail, sendMail } from "./mail.ts";
import { memberAudit } from "./member-audit.ts";
import { appTables } from "./schema.ts";
import { signUpCompletion } from "./signup-completion.ts";
import { type PreviewIcon, startSocialSignUp } from "./social-signup.ts";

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
            // 明示的な連携は Better Auth が元のログイン状態を確かめる。自動連携では
            // Google が現在の所有者を保証できる Gmail と Workspace だけを信用する。
            mapProfileToUser: async (profile) => ({
              emailVerified:
                profile.email_verified === true &&
                (profile.email.toLowerCase().endsWith("@gmail.com") ||
                  (typeof profile.hd === "string" && profile.hd.trim().length > 0) ||
                  Boolean((await getOAuthState())?.link)),
            }),
          },
        }
      : {}),
  } satisfies BetterAuthOptions["socialProviders"];
}

/** 認証の前後の処理: 重要な操作の前の確認（10分ルール）、通知、端末の記録 */
function authHooks(
  { DB, config, secrets }: Pick<Bindings, "DB" | "config" | "secrets">,
  activateAndDispatch: (id: string) => Promise<void>,
  pendingPasskeyMails: Map<string, string>,
  log: Logger,
) {
  return {
    before: createAuthMiddleware(async (ctx) => {
      if (FRESH_ONLY_PATHS.has(ctx.path)) {
        const current = await getSessionFromCtx(ctx);
        if (current && !isFresh(current.session.createdAt)) {
          throw new APIError("FORBIDDEN", { code: "SESSION_NOT_FRESH", message: "Session is not fresh" });
        }
      }
      if (isPasskeyMutation(ctx.path)) {
        const current = await getSessionFromCtx(ctx);
        if (current && canUseEmailLogin(config, current.user)) {
          const mail = memberChangedMail(config, current.user.email, formatJst(new Date()), "パスキー");
          const id = await prepareMail(DB, mail);
          pendingPasskeyMails.set(`${ctx.path}:${current.user.id}`, id);
        }
      }
    }),
    after: createAuthMiddleware(async (ctx) => {
      if (isPasskeyMutation(ctx.path) && !isAPIError(ctx.context.returned)) {
        const current = await getSessionFromCtx(ctx);
        const key = current ? `${ctx.path}:${current.user.id}` : "";
        const id = pendingPasskeyMails.get(key);
        if (id) {
          await activateAndDispatch(id);
          pendingPasskeyMails.delete(key);
        }
      }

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
      // Cloudflare の位置情報。画面側（Hono）から呼んだ場合はヘッダーで受け取る
      const region =
        regionLabel(ctx.request?.cf) ?? (ctx.request ? null : decodeRegion(ctx.headers?.get("x-app-region")));
      await trackDeviceLogin(
        { DB, config, secrets },
        user,
        hash,
        label,
        region,
        (p) => ctx.context.runInBackground(p),
        log,
      );
    }),
  };
}

const isPasskeyMutation = (path: string) =>
  path === "/passkey/verify-registration" || path === "/passkey/delete-passkey";

/** 新しい端末を記録し、初回以外は本人に知らせる */
async function trackDeviceLogin(
  { DB, config, secrets }: Pick<Bindings, "DB" | "config" | "secrets">,
  user: { id: string; email: string; emailVerified: boolean },
  hash: string,
  label: string,
  region: string | null,
  runInBackground: (p: Promise<unknown>) => void,
  log: Logger,
) {
  const devices = deviceStore(DB);
  const now = new Date();
  const known = await devices.find(user.id, hash);
  if (known) return devices.touch(known, label, now);
  const isSignUp = (await devices.count(user.id)) === 0;
  await devices.add(user.id, hash, label, now, !isSignUp);
  if (isSignUp) return;
  await notifyNewDevice(
    { DB, config, secrets },
    user,
    newDeviceMail(config, user.email, formatJst(now), label, region),
    runInBackground,
    log,
  );
}

/** 新しい端末からのログインを、確認済みのメールアドレスに知らせる（会員ごとに1時間3通まで） */
async function notifyNewDevice(
  { DB, config, secrets }: Pick<Bindings, "DB" | "config" | "secrets">,
  user: { id: string; email: string; emailVerified: boolean },
  mail: Mail,
  runInBackground: (p: Promise<unknown>) => void,
  log: Logger,
) {
  if (!mailEnabled(config) || !user.emailVerified || isPlaceholderEmail(user.email)) return;
  const allowed = await throttleStore(DB).take([{ key: `notify:${user.id}`, limit: { windowSec: 3600, max: 3 } }]);
  if (!allowed.ok) return;
  const child = log.background();
  runInBackground(
    sendMail(config, secrets, mail, connect)
      .catch(() => child.emit({ event: "notification.send_failed" }))
      .finally(() => child.finish()),
  );
}

/** 確認コードの送信の Promise を控える（createAuth の sendCode が待つ）。渡した Promise をそのまま返す */
type TrackCode = (sending: Promise<void>) => Promise<void>;

/** 退会した会員のうち、後片付けに使う値（Better Auth が渡す会員の情報から読む） */
const deletedUser = z.object({
  iconKey: z.string().nullish(),
  email: z.string(),
  emailVerified: z.boolean(),
});

const accountNotificationKey = (action: string, context: { path: string } | null, userId: string, providerId: string) =>
  `${action}:${context?.path ?? ""}:${userId}:${providerId}`;

function accountDatabaseHooks(
  DB: D1Database,
  config: Bindings["config"],
  activateAndDispatch: (id: string) => Promise<void>,
  pendingMails: Map<string, string>,
) {
  const actionHooks = (action: "create" | "delete") => ({
    before: async (account: { providerId: string; userId: string }, context: { path: string } | null) => {
      const path = action === "create" ? "/callback/:id" : "/unlink-account";
      if (context?.path !== path || !providerSchema.safeParse(account.providerId).success) return;
      // 停止中の会員には、LINE・Google の自動のつなぎ込みでもログイン方法を足さず、ほかのログイン方法と同じ案内にする
      // （同時の停止は、DB のトリガーでも断る。migrations/0014_member_suspension_guard.sql）
      if (action === "create" && (await memberStore(DB).find(account.userId))?.suspended)
        throw new APIError("FORBIDDEN", { code: SUSPENDED, message: SUSPENDED });
      const email = await userStore(DB).notificationEmail(account.userId);
      if (!email || !mailEnabled(config)) return;
      const mail = memberChangedMail(config, email, formatJst(new Date()), "ログイン方法");
      const id = await prepareMail(DB, mail);
      pendingMails.set(accountNotificationKey(action, context, account.userId, account.providerId), id);
    },
    after: async (account: { providerId: string; userId: string }, context: { path: string } | null) => {
      const key = accountNotificationKey(action, context, account.userId, account.providerId);
      const id = pendingMails.get(key);
      if (!id) return;
      await activateAndDispatch(id);
      pendingMails.delete(key);
    },
  });
  return {
    account: {
      create: actionHooks("create"),
      delete: actionHooks("delete"),
    },
  } satisfies NonNullable<BetterAuthOptions["databaseHooks"]>;
}

function userOptions(
  DB: D1Database,
  ICONS: R2Bucket,
  IMAGES: ImagesBinding,
  log: Logger,
  previewIcon: PreviewIcon,
  config: Bindings["config"],
  pendingDeletionMails: Map<string, string>,
  activateAndDispatch: (id: string) => Promise<void>,
) {
  const validateUserInfo: NonNullable<BetterAuthOptions["user"]>["validateUserInfo"] = async (
    { user, source },
    ctx,
  ) => {
    const verdict = signUpGate(source);
    if (verdict && source.method === "oauth" && source.oauth) {
      await startSocialSignUp(
        DB,
        config,
        ctx,
        { user, oauth: source.oauth },
        iconStore(ICONS, IMAGES, log),
        previewIcon,
      );
    }
    return verdict;
  };
  return {
    deleteUser: {
      enabled: true,
      // 退会したら、アイコンの画像も消す（画面からでも /api/auth/delete-user からでも、ここを通る）。会員はもう
      // 消えているので、画像を消し損ねても退会は止めず、キーをログに出す（運営が手で消す）
      beforeDelete: async (user) => {
        const email = await userStore(DB).notificationEmail(user.id);
        if (!email || !mailEnabled(config)) return;
        const mail = accountDeletedMail(config, email, formatJst(new Date()));
        const id = await prepareMail(DB, mail);
        pendingDeletionMails.set(user.id, id);
      },
      afterDelete: async (user) => {
        const { iconKey } = deletedUser.parse(user);
        const pending = pendingDeletionMails.get(user.id);
        if (pending) {
          await activateAndDispatch(pending);
          pendingDeletionMails.delete(user.id);
        }
        if (iconKey) await iconStore(ICONS, IMAGES, log).remove(iconKey);
      },
    },
    // 会員を作るのは新規登録の完了の処理だけ。Better Auth が自分で作る経路（メールのコード、LINE・Google のコールバック）は
    // 止めて登録の途中に回す（src/domain/signup.ts）。LINE・Google は、ここで確かめた識別子を登録の途中の情報にする
    validateUserInfo,
  } satisfies BetterAuthOptions["user"];
}

function betterAuthFor(
  { DB, ICONS, IMAGES, config, secrets }: Omit<Bindings, "METRICS">,
  previewIcon: PreviewIcon,
  trackCode: TrackCode,
  executionCtx: Pick<ExecutionContext, "waitUntil">,
  log: Logger,
) {
  const send = (mail: Mail) => sendMail(config, secrets, mail, connect);
  const pendingAccountMails = new Map<string, string>();
  const pendingPasskeyMails = new Map<string, string>();
  const pendingDeletionMails = new Map<string, string>();

  const activateAndDispatch = async (id: string) => {
    await activateMail(DB, id);
    executionCtx.waitUntil(dispatch(DB, send, log.background()));
  };

  return betterAuth({
    logger: { disabled: true },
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
        // Google は上の判定と既存会員側の確認が両方必要なため、信頼済みに含めない。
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

    user: userOptions(DB, ICONS, IMAGES, log, previewIcon, config, pendingDeletionMails, activateAndDispatch),

    // OAuth の途中で失敗したときの戻り先（errorCallbackURL がない場合）
    // better-call は APIError を応答に変換するが、その他の例外はそのまま console に出す。
    // 後者だけを handler で受け、応答の 500 は HTTP の共通処理で記録する。
    onAPIError: { errorURL: `${config.baseUrl}/`, throw: true },

    rateLimit: {
      enabled: true,
      storage: "database",
      window: 60,
      max: 60,
    },

    databaseHooks: accountDatabaseHooks(DB, config, activateAndDispatch, pendingAccountMails),

    advanced: {
      useSecureCookies: config.secure,
      ipAddress: { ipAddressHeaders: ["cf-connecting-ip"] },
      // 送信などを待たずに応答する（確認コードの送信は、画面が createAuth の sendCode で終わりを待つ）
      backgroundTasks: { handler: (p: Promise<unknown>) => executionCtx.waitUntil(p) },
    },

    hooks: authHooks({ DB, config, secrets }, activateAndDispatch, pendingPasskeyMails, log),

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
      passkey({
        rpID: new URL(config.baseUrl).hostname,
        rpName: config.appName,
        origin: new URL(config.baseUrl).origin,
        authenticatorSelection: { residentKey: "required", userVerification: "required" },
      }),
      appTables,
      // 会員の利用停止（docs/rules.md「会員の利用停止」）。停止中の会員は、どの方法でも本人を確かめた後、ログインの状態を作る
      // 直前で止まる（BANNED_USER）。停止・再開はサービス管理者の画面（src/features/admin/members.ts）から行う
      admin(),
      signUpCompletion,
      memberAudit(DB, log.emit),
    ],
  });
}

/**
 * 画面の処理に渡す Better Auth。API とリクエストの処理と、確認コードの送信を待つ関数（sendCode）だけを返す。
 * Better Auth のインスタンスは options（秘密と D1）を持つので、そのまま渡すと console.log などで実行時に秘密が出る
 */
export function createAuth(
  bindings: Omit<Bindings, "METRICS">,
  executionCtx: Pick<ExecutionContext, "waitUntil">,
  previewIcon: (icons: IconStore, url: string, emit: Logger["emit"]) => Promise<string | null>,
  log = createLogger("http"),
) {
  const sending: Promise<void>[] = [];
  const { api, handler } = betterAuthFor(
    bindings,
    (icons, url) => previewIcon(icons, url, log.emit),
    (p) => {
      sending.push(p);
      return p;
    },
    executionCtx,
    log,
  );
  return {
    api,
    handler: async (request: Request) => {
      try {
        return await handler(request);
      } catch {
        return new Response(null, { status: 500, statusText: "Internal Server Error" });
      }
    },
    /**
     * 確認コードを送る API（sendVerificationOTP・requestEmailChangeEmailOTP）を call で呼び、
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

function decodeRegion(value: string | null | undefined): string | null {
  if (!value) return null;
  try {
    return decodeURIComponent(value).slice(0, 40) || null;
  } catch {
    return null;
  }
}

// アプリの合成。外部との接続（D1・R2・Images・秘密・送信）は、ここで秘密を閉じ込めた関数にして c.var に入れる。
// 秘密の値と D1 そのものは Hono に渡さない（handle）。features には設定（AppConfig）と c.var だけを見せる（src/http/context.ts）
import { createLogger, type Logger } from "./infra/log.ts";
import { previewIcon } from "./usecases/import-icon.ts";
import { connect } from "cloudflare:sockets";
import { Hono, type MiddlewareHandler } from "hono";
import { csrf } from "hono/csrf";
import { HTTPException } from "hono/http-exception";
import type { AppConfig, Bindings } from "./config.ts";
import { onboarded } from "./domain/member.ts";
import { account } from "./features/account/routes.ts";
import { admin } from "./features/admin/routes.ts";
import { api } from "./features/api/routes.ts";
import { emailChange } from "./features/email-change/routes.ts";
import { help } from "./features/help/routes.ts";
import { icons } from "./features/icons/routes.ts";
import { link } from "./features/link/routes.ts";
import { login } from "./features/login/routes.ts";
import { mypage } from "./features/mypage/routes.ts";
import { onboarding } from "./features/onboarding/routes.ts";
import { passkeys } from "./features/passkeys/routes.ts";
import { phoneChange } from "./features/phone-change/routes.ts";
import { profile } from "./features/profile/routes.ts";
import { reauth } from "./features/reauth/routes.ts";
import { signup } from "./features/signup/routes.ts";
import { staff } from "./features/staff/routes.ts";
import { assets } from "./http/assets.ts";
import type { AppEnv, Services } from "./http/context.ts";
import { sealedCookies } from "./http/cookies.ts";
import { CSP_BASE, SECURITY_HEADERS } from "./http/headers.ts";
import { getSession } from "./http/session.ts";
import { layout } from "./http/render.ts";
import { messageBody } from "./http/views/pages.ts";
import { createAdminAuth } from "./infra/admin-auth.ts";
import { createAuth } from "./infra/auth.ts";
import { createStaffAuth } from "./infra/staff-auth.ts";
import { sendMail } from "./infra/mail.ts";
import { notificationQueue, pendingMailSender } from "./infra/notification-outbox.ts";
import { iconStore } from "./infra/icons.ts";
import { securityMetrics } from "./infra/security-metrics.ts";
import { createStore } from "./infra/store.ts";
import { verifyTurnstile } from "./infra/turnstile.ts";

type CreateServices = (req: Request, executionCtx: Pick<ExecutionContext, "waitUntil">) => Services;

/** 秘密と D1 を閉じ込めた関数（Services）を、リクエストごとに作る関数を返す */
const servicesFor =
  ({ DB, ICONS, IMAGES, METRICS, config, secrets }: Bindings, log: Logger): CreateServices =>
  (req, executionCtx) => ({
    auth: createAuth({ DB, ICONS, IMAGES, config, secrets }, executionCtx, previewIcon, log),
    adminAuth: createAdminAuth({ DB, config, secrets }, executionCtx, log),
    staffAuth: createStaffAuth({ DB, config, secrets }, executionCtx, log),
    store: createStore(DB),
    queueMail: notificationQueue(
      DB,
      (mail) => sendMail(config, secrets, mail, connect),
      (task) => executionCtx.waitUntil(task),
      log,
    ),
    sendQueuedMails: pendingMailSender(
      DB,
      (mail) => sendMail(config, secrets, mail, connect),
      (task) => executionCtx.waitUntil(task),
      log,
    ),
    icons: iconStore(ICONS, IMAGES, log),
    cookies: sealedCookies(secrets.authSecret),
    verifyTurnstile: (token) =>
      verifyTurnstile(secrets.turnstileSecretKey, token, req.headers.get("cf-connecting-ip") ?? undefined),
    sendMail: (mail) => sendMail(config, secrets, mail, connect),
    countFor: securityMetrics(METRICS, new URL(config.baseUrl).host, log.emit),
  });

/** Hono が受け取る値。秘密の値と D1 そのものは含めず、それを閉じ込めた関数を作る関数だけを渡す */
type AppBindings = { config: AppConfig; log: Logger; createServices: CreateServices };

const app = new Hono<{ Bindings: AppBindings; Variables: AppEnv["Variables"] }>();

app.use("*", async (c, next) => {
  const { config } = c.env;
  c.set("emit", c.env.log.emit);
  // Hono の中で作る（ここで出た例外も app.onError が受ける）
  const services = c.env.createServices(c.req.raw, c.executionCtx);
  c.set("auth", services.auth);
  c.set("adminAuth", services.adminAuth);
  c.set("staffAuth", services.staffAuth);
  c.set("store", services.store);
  c.set("queueMail", services.queueMail);
  c.set("sendQueuedMails", services.sendQueuedMails);
  c.set("icons", services.icons);
  c.set("cookies", services.cookies);
  c.set("verifyTurnstile", services.verifyTurnstile);
  c.set("sendMail", services.sendMail);
  c.set("countFor", services.countFor);
  c.set("csp", CSP_BASE);
  await next();
  // c.header は、ヘッダーを変更できない Response でも作り直して設定する
  c.header("Content-Security-Policy", c.get("csp"));
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) c.header(name, value);
  if (config.secure) c.header("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  // 画面と、会員の情報を返す JSON は、ブラウザや途中のキャッシュに残さない
  if (/^(text\/html|application\/json)/.test(c.res.headers.get("content-type") ?? ""))
    c.header("Cache-Control", "no-store");
});

// ここから下は features と同じ型（秘密と D1 は見えない）
const site = new Hono<AppEnv>();

// 他サイトからのフォーム送信を拒否（403）。受け付けるのは BASE_URL（ローカル開発では LAN のアドレス）の Origin だけ
const sameOrigin: MiddlewareHandler<AppEnv> = (c, next) =>
  csrf({ origin: new URL(c.env.config.baseUrl).origin })(c, next);
site.use("*", sameOrigin);

// 会員登録（お名前・メールアドレス・電話番号）が済むまで、マイページなどは登録の画面（/onboarding）へ回す。
// 登録・変更の画面・本人確認・ログアウト・退会は対象外
const NEEDS_ONBOARDING = /^\/(mypage|link\/|unlink\/|passkeys\/|sessions\/)/;
site.use("*", async (c, next) => {
  if (!NEEDS_ONBOARDING.test(c.req.path)) return next();
  const s = await getSession(c);
  if (s && !onboarded(c.env.config, s.user)) {
    return c.redirect("/onboarding");
  }
  return next();
});

site.route("/", assets);
for (const feature of [
  api,
  login,
  signup,
  onboarding,
  profile,
  mypage,
  reauth,
  link,
  passkeys,
  emailChange,
  phoneChange,
  account,
  help,
  icons,
  admin,
  staff,
]) {
  site.route("/", feature);
}
app.route("/", site);

app.notFound((c) =>
  c.html(
    layout({
      title: "ページが見つかりません",
      app: c.env.config.appName,
      body: messageBody({
        heading: "ページが見つかりません",
        text: "URLを確かめてください。",
        href: "/",
        link: "トップへ",
      }),
    }),
    404,
  ),
);

app.onError((err, c) => {
  // 他サイトからのフォーム送信（csrf）などは、その状態コードのまま返す
  if (err instanceof HTTPException) {
    return c.html(
      layout({
        title: "受け付けられませんでした",
        app: c.env.config.appName,
        body: messageBody({
          heading: "受け付けられませんでした",
          text: "このページを開き直してから、もう一度お試しください。",
          href: "/",
          link: "トップへ",
        }),
      }),
      err.status,
    );
  }
  c.env.log.emit({ event: "http.failed", http_status: 500 });
  return c.html(
    layout({
      title: "エラー",
      app: c.env.config.appName,
      body: messageBody({
        heading: "エラーが発生しました",
        text: "時間をおいて、もう一度お試しください。",
        href: "/",
        link: "トップへ",
      }),
    }),
    500,
  );
});

/** Workers の入口（src/index.ts）から呼ぶ。Hono には設定と、秘密と D1 を閉じ込めた関数を作る関数だけを渡す */
export const handle = async (
  req: Request,
  bindings: Bindings,
  executionCtx: ExecutionContext,
  log = createLogger("http"),
) => {
  const response = await app.fetch(
    req,
    { log, config: bindings.config, createServices: servicesFor(bindings, log) },
    executionCtx,
  );
  log.finish(response.status);
  return response;
};

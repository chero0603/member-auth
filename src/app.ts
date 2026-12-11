// アプリの合成。外部との接続（D1・秘密・送信）は、ここで秘密を閉じ込めた関数にして c.var に入れる。
// features には設定（AppConfig）と c.var だけを見せる（src/http/context.ts）
import { Hono, type MiddlewareHandler } from "hono";
import { csrf } from "hono/csrf";
import { HTTPException } from "hono/http-exception";
import type { Bindings } from "./config.ts";
import { onboarded } from "./domain/member.ts";
import { account } from "./features/account/routes.ts";
import { api } from "./features/api/routes.ts";
import { emailChange } from "./features/email-change/routes.ts";
import { link } from "./features/link/routes.ts";
import { login } from "./features/login/routes.ts";
import { mypage } from "./features/mypage/routes.ts";
import { onboarding } from "./features/onboarding/routes.ts";
import { passkeys } from "./features/passkeys/routes.ts";
import { phoneChange } from "./features/phone-change/routes.ts";
import { profile } from "./features/profile/routes.ts";
import { reauth } from "./features/reauth/routes.ts";
import { assets } from "./http/assets.ts";
import type { AppEnv } from "./http/context.ts";
import { signedCookies } from "./http/cookies.ts";
import { CSP_BASE, SECURITY_HEADERS } from "./http/headers.ts";
import { getSession } from "./http/session.ts";
import { layout } from "./http/views/layout.ts";
import { messageBody } from "./http/views/pages.ts";
import { createAuth } from "./infra/auth.ts";
import { sendMail } from "./infra/mail.ts";
import { createStore } from "./infra/store.ts";
import { verifyTurnstile } from "./infra/turnstile.ts";

export const app = new Hono<{ Bindings: Bindings; Variables: AppEnv["Variables"] }>();

app.use("*", async (c, next) => {
  const { DB, config, secrets } = c.env;
  c.set("auth", createAuth(c.env, c.executionCtx));
  c.set("store", createStore(DB));
  c.set("cookies", signedCookies(secrets.authSecret));
  c.set("verifyTurnstile", (token) =>
    verifyTurnstile(secrets.turnstileSecretKey, token, c.req.header("cf-connecting-ip")),
  );
  c.set("sendMail", (mail) => sendMail(config, secrets, mail));
  c.set("csp", CSP_BASE);
  await next();
  // c.header は、ヘッダーを変更できない Response でも作り直して設定する
  c.header("Content-Security-Policy", c.get("csp"));
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) c.header(name, value);
  if (config.secure) c.header("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  if ((c.res.headers.get("content-type") ?? "").startsWith("text/html")) c.header("Cache-Control", "no-store");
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
  onboarding,
  profile,
  mypage,
  reauth,
  link,
  passkeys,
  emailChange,
  phoneChange,
  account,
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
  console.error(err);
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

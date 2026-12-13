// ログイン画面、LINE・Google でのログイン、ログアウト。メールアドレスでのログインは email.ts
import { Hono } from "hono";
import { mailEnabled, providerSchema } from "../../domain/member.ts";
import { loginError, redirectUrl, redirectWithCookies } from "../../http/auth-response.ts";
import type { AppEnv } from "../../http/context.ts";
import { render } from "../../http/render.ts";
import { getSession } from "../../http/session.ts";
import { emailLogin } from "./email.ts";
import { loginBody } from "./views.ts";

export const login = new Hono<AppEnv>();

/** 退会・登録の取り消しのあとの案内（?done=） */
const DONE_NOTICES = new Map(
  Object.entries({
    deleted: "退会しました。ご利用ありがとうございました。",
    cancelled: "会員登録を取り消しました。以前に登録した方法でログインしてください。",
    signup_cancelled: "会員登録をやめました。入力した内容は保存していません。",
  }),
);

login.get("/", async (c) => {
  if (await getSession(c)) return c.redirect("/mypage");
  const enabled = c.env.config.providers;
  return render(
    c,
    "ログイン・会員登録",
    loginBody({
      ...enabled,
      email: mailEnabled(c.env.config),
      error: loginError(c.req.query("error")),
      notice: DONE_NOTICES.get(c.req.query("done") ?? "") ?? null,
      termsUrl: c.env.config.termsUrl,
      privacyUrl: c.env.config.privacyUrl,
    }),
    { passkey: true },
  );
});

login.post("/login/:provider{line|google}", async (c) => {
  const provider = providerSchema.parse(c.req.param("provider"));
  if (!c.env.config.providers[provider]) return c.redirect("/");
  const res = await c.get("auth").api.signInSocial({
    body: { provider, callbackURL: "/mypage", errorCallbackURL: "/", requestSignUp: true },
    headers: c.req.raw.headers,
    asResponse: true,
  });
  const url = await redirectUrl(res);
  if (!url) return c.redirect("/?error=unknown");
  return redirectWithCookies(c, url, res.headers);
});

login.post("/logout", async (c) => {
  const res = await c.get("auth").api.signOut({ headers: c.req.raw.headers, asResponse: true });
  return redirectWithCookies(c, "/", res.headers);
});

login.route("/", emailLogin);

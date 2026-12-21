// サービス管理者のログイン（パスキー）と、パスキーの登録（メールのコードで本人を確かめてから）、ログアウト
import { Hono } from "hono";
import { adminStep, canRegisterAsAdmin } from "../../domain/admin.ts";
import { deviceLabel } from "../../domain/ua.ts";
import { redirectWithCookies } from "../../http/auth-response.ts";
import { codeLogin } from "../../http/code-login.ts";
import type { AppEnv, C } from "../../http/context.ts";
import type { FieldError } from "../../http/fields.ts";
import { render } from "../../http/render.ts";
import { NOTICE_OTP_TYPE } from "../../http/send-code.ts";
import { adminReturnPath, adminSession } from "./session.ts";
import { adminLoginBody, adminPasskeyBody } from "./views.ts";

export const adminLogin = new Hono<AppEnv>();

const loginPage = async (c: C, errors: FieldError[] = [], email = "") => {
  const { turnstileSiteKey } = c.env.config;
  // ログイン中なら、重要な操作の前の本人確認として出す
  const confirming = adminStep(await adminSession(c)) === "ready";
  const next = adminReturnPath(c.req.query("next"));
  return render(c, "管理画面にログイン", adminLoginBody({ confirming, next, email, errors, turnstileSiteKey }), {
    turnstile: Boolean(turnstileSiteKey) && !confirming,
    passkey: true,
    form: true,
    status: errors.length ? 400 : 200,
  });
};

adminLogin.get("/admin/login", (c) => loginPage(c));

// コードで確かめたあとは、パスキーの登録へ進む。作るコードは、ログインには使えない種類にする
adminLogin.route(
  "/",
  codeLogin({
    path: "/admin/login",
    throttle: "admin",
    canUseCode: async (c, email) => canRegisterAsAdmin(await c.var.store.admins.findByEmail(email)),
    send: async (c, email, allowed) => {
      const { api } = c.var.adminAuth;
      if (allowed) await api.sendVerificationOTP({ body: { email, type: "sign-in" } });
      else await api.createVerificationOTP({ body: { email, type: NOTICE_OTP_TYPE } });
    },
    verify: (c, email, otp, allowed) => {
      const { api } = c.var.adminAuth;
      return allowed
        ? api.signInEmailOTP({ body: { email, otp }, headers: c.req.raw.headers, asResponse: true })
        : api.checkVerificationOTP({ body: { email, type: NOTICE_OTP_TYPE, otp }, asResponse: true });
    },
    loginPage,
    done: "/admin/passkey",
  }),
);

adminLogin.get("/admin/passkey", async (c) => {
  const current = await adminSession(c);
  if (!current || adminStep(current) !== "passkey") return c.redirect("/admin/login");
  if (await c.var.store.admins.hasPasskey(current.user.id)) return c.redirect("/admin/login");
  const body = adminPasskeyBody(deviceLabel(c.req.header("user-agent")));
  return render(c, "パスキーの登録", body, { passkey: true });
});

/** 開けるのは、パスキーの登録とログインに使う API だけ。ほかの Better Auth の API は、画面の処理からだけ呼ぶ */
adminLogin.on(
  ["GET", "POST"],
  "/admin/api/auth/passkey/:operation{generate-register-options|verify-registration|generate-authenticate-options|verify-authentication}",
  (c) => c.var.adminAuth.handler(c.req.raw),
);

adminLogin.post("/admin/logout", async (c) => {
  const res = await c.var.adminAuth.api.signOut({ headers: c.req.raw.headers, asResponse: true });
  return redirectWithCookies(c, "/admin/login", res.headers);
});

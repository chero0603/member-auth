// サービス管理者のログイン（メールのコード → パスキー）とログアウト
import { Hono } from "hono";
import { adminStep, canSignInAsAdmin } from "../../domain/admin.ts";
import { maskEmail } from "../../domain/email.ts";
import { deviceLabel } from "../../domain/ua.ts";
import { checkCode, otpError, redirectWithCookies } from "../../http/auth-response.ts";
import { clearCookie, cookieEmail, setCodeCookie } from "../../http/code-cookies.ts";
import type { AppEnv, C } from "../../http/context.ts";
import { checkFields, codeField, errorOn, type FieldError, FIELDS, pageError } from "../../http/fields.ts";
import { emailLoginForm, otpForm, readForm } from "../../http/forms.ts";
import { render } from "../../http/render.ts";
import { clientIp, NOTICE_OTP_TYPE } from "../../http/send-code.ts";
import { codeBody, type CodeState } from "../../http/views/pages.ts";
import { emailWait, resendNotice, sendEmailCode, sendError } from "../../usecases/send-code.ts";
import { adminReturnPath, adminSession } from "./session.ts";
import { adminLoginBody, adminPasskeyBody } from "./views.ts";

export const adminLogin = new Hono<AppEnv>();

const OTP_COOKIE = "admin_otp_email";

/**
 * 回数制限の記録での宛先。会員のログインとは分けて数える。送り元ごとにも分けるのは、宛先だけで数えると、
 * 他人が上限まで使い切って、管理者をログインできなくできるため（管理者には、メールのほかの入口が無い）
 */
const throttleName = (c: C, email: string) => `admin:${clientIp(c)}:${email}`;

const canSignIn = async (c: C, email: string) => canSignInAsAdmin(await c.var.store.admins.findByEmail(email));

/**
 * コードを送る。管理者でなければ、作るだけで送らない。画面の応答（間違えた回数・有効期限を含む）を同じにして、
 * 管理者のアドレスかどうかを知らせないため。作るコードは、ログインには使えない種類にする
 */
const sendCode = (c: C, email: string) =>
  sendEmailCode(
    c.var.store.throttle,
    throttleName(c, email),
    clientIp(c),
    async () => {
      const { api } = c.var.adminAuth;
      if (await canSignIn(c, email)) await api.sendVerificationOTP({ body: { email, type: "sign-in" } });
      else await api.createVerificationOTP({ body: { email, type: NOTICE_OTP_TYPE } });
    },
    c.var.emit,
    "known",
    c.var.count,
  );

const loginPage = (c: C, errors: FieldError[] = [], email = "") => {
  const { turnstileSiteKey } = c.env.config;
  return render(c, "管理画面にログイン", adminLoginBody({ email, errors, turnstileSiteKey }), {
    turnstile: Boolean(turnstileSiteKey),
    form: true,
    status: errors.length ? 400 : 200,
  });
};

adminLogin.get("/admin/login", (c) => loginPage(c));

adminLogin.post("/admin/login", async (c) => {
  const { email, "cf-turnstile-response": token } = await readForm(c, emailLoginForm);
  const invalid = checkFields([FIELDS.email], { email });
  if (invalid.length) return loginPage(c, invalid, email);
  if (!(await c.var.verifyTurnstile(token)))
    return loginPage(c, pageError("確認が完了しませんでした。もう一度お試しください。"), email);
  const error = sendError(await sendCode(c, email));
  if (error) return loginPage(c, errorOn("email", error), email);
  await setCodeCookie(c, OTP_COOKIE, email);
  return c.redirect("/admin/login/code");
});

const codePage = async (c: C, email: string, state: CodeState = {}) =>
  render(
    c,
    "認証コードの入力",
    codeBody({
      heading: "認証コードの入力",
      destination: maskEmail(email),
      action: "/admin/login/verify",
      resendAction: "/admin/login/resend",
      resendWait: await emailWait(c.var.store.throttle, throttleName(c, email)),
      backHref: "/admin/login",
      ...state,
    }),
    { status: state.errors?.length ? 400 : 200, resend: true, form: true },
  );

adminLogin.get("/admin/login/code", async (c) => {
  const email = await cookieEmail(c, OTP_COOKIE);
  return email ? codePage(c, email) : c.redirect("/admin/login");
});

adminLogin.post("/admin/login/resend", async (c) => {
  const email = await cookieEmail(c, OTP_COOKIE);
  if (!email) return c.redirect("/admin/login");
  const result = await sendCode(c, email);
  return codePage(c, email, { errors: pageError(sendError(result)), notice: resendNotice(result) });
});

adminLogin.post("/admin/login/verify", async (c) => {
  const email = await cookieEmail(c, OTP_COOKIE);
  if (!email) return c.redirect("/admin/login");
  const { otp } = await readForm(c, otpForm);
  const invalid = checkFields([codeField("otp")], { otp });
  if (invalid.length) return codePage(c, email, { errors: invalid, otp });
  const { api } = c.var.adminAuth;
  const allowed = await canSignIn(c, email);
  const { res, err } = await checkCode(c, () =>
    allowed
      ? api.signInEmailOTP({ body: { email, otp }, headers: c.req.raw.headers, asResponse: true })
      : api.checkVerificationOTP({ body: { email, type: NOTICE_OTP_TYPE, otp }, asResponse: true }),
  );
  if (!allowed || !res.ok) {
    const code = res.ok || err.code === "USER_NOT_FOUND" ? "INVALID_OTP" : err.code;
    return codePage(c, email, { errors: errorOn("otp", otpError(code)), otp });
  }
  clearCookie(c, OTP_COOKIE);
  return redirectWithCookies(c, "/admin/passkey", res.headers);
});

/** パスキーの登録（まだ無いとき）か確認。重要な操作の前の本人確認も、ここで行う */
adminLogin.get("/admin/passkey", async (c) => {
  const current = await adminSession(c);
  if (!current || adminStep(current) === "login") return c.redirect("/admin/login");
  const registered = (await c.var.store.admins.passkeyCount(current.user.id)) > 0;
  const body = adminPasskeyBody({
    registered,
    next: adminReturnPath(c.req.query("next")),
    label: deviceLabel(c.req.header("user-agent")),
  });
  return render(c, registered ? "パスキーで確認" : "パスキーの登録", body, { passkey: true });
});

/** 開けるのは、パスキーの登録と確認に使う API だけ。ほかの Better Auth の API は、画面の処理からだけ呼ぶ */
adminLogin.on(
  ["GET", "POST"],
  "/admin/api/auth/passkey/:operation{generate-register-options|verify-registration|generate-authenticate-options|verify-authentication}",
  (c) => c.var.adminAuth.handler(c.req.raw),
);

adminLogin.post("/admin/logout", async (c) => {
  const res = await c.var.adminAuth.api.signOut({ headers: c.req.raw.headers, asResponse: true });
  return redirectWithCookies(c, "/admin/login", res.headers);
});

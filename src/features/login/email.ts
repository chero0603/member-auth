// メールアドレスでのログイン（確認コード）
import { Hono } from "hono";
import { isEmail, maskEmail } from "../../domain/email.ts";
import { mailEnabled } from "../../domain/member.ts";
import { apiError, authHeaders, otpError, redirectWithCookies } from "../../http/auth-response.ts";
import { clearCookie, cookieEmail, setCodeCookie } from "../../http/code-cookies.ts";
import type { AppEnv, C } from "../../http/context.ts";
import { emailForm, otpForm, readForm } from "../../http/forms.ts";
import { render } from "../../http/render.ts";
import { emailWait, sendLoginCode } from "../../http/send-code.ts";
import { getSession } from "../../http/session.ts";
import { codeBody, emailEntryBody } from "../../http/views/pages.ts";
import { turnstileToken } from "./forms.ts";
import { resendNotice, sendError } from "../../usecases/send-code.ts";

export const emailLogin = new Hono<AppEnv>();

export const OTP_COOKIE = "otp_email";

emailLogin.get("/login/email", async (c) => {
  if (!mailEnabled(c.env.config)) return c.redirect("/");
  if (await getSession(c)) return c.redirect("/mypage");
  const turnstileSiteKey = c.env.config.turnstileSiteKey;
  const turnstile = Boolean(turnstileSiteKey);
  return render(c, "メールアドレスでログイン", emailEntryBody({ turnstileSiteKey }), { turnstile });
});

emailLogin.post("/login/email", async (c) => {
  if (!mailEnabled(c.env.config)) return c.redirect("/");
  const { email, "cf-turnstile-response": token } = await readForm(c, emailForm.extend(turnstileToken));
  const turnstileSiteKey = c.env.config.turnstileSiteKey;
  const turnstile = Boolean(turnstileSiteKey);
  const again = (error: string) =>
    render(c, "メールアドレスでログイン", emailEntryBody({ error, email, turnstileSiteKey }), {
      turnstile,
      status: 400,
    });
  if (!isEmail(email)) return again("メールアドレスの形式を確かめてください。");
  if (!(await c.var.verifyTurnstile(token))) {
    return again("確認が完了しませんでした。もう一度お試しください。");
  }
  // 少し前に送ったばかりなら送り直さず、そのコードを入力してもらう
  const error = sendError(await sendLoginCode(c, email, "entered"));
  if (error) return again(error);
  await setCodeCookie(c, OTP_COOKIE, email);
  return c.redirect("/login/email/code");
});

export const loginCodePage = async (c: C, email: string, error?: string | null, notice?: string | null) =>
  render(
    c,
    "ログインコードの入力",
    codeBody({
      heading: "ログインコードの入力",
      destination: maskEmail(email),
      action: "/login/email/verify",
      resendAction: "/login/email/resend",
      resendWait: await emailWait(c, email),
      backHref: "/login/email",
      error,
      notice,
    }),
    { status: error ? 400 : 200, resend: true },
  );

emailLogin.get("/login/email/code", async (c) => {
  const email = await cookieEmail(c, OTP_COOKIE);
  if (!email) return c.redirect("/login/email");
  const notice =
    c.req.query("from") === "phone"
      ? "電話番号を確認しました。新しい端末からのログインのため、登録済みのメールアドレスにも確認コードを送りました。"
      : null;
  return loginCodePage(c, email, null, notice);
});

emailLogin.post("/login/email/resend", async (c) => {
  const email = await cookieEmail(c, OTP_COOKIE);
  if (!email) return c.redirect("/login/email");
  const r = await sendLoginCode(c, email, "entered");
  return loginCodePage(c, email, sendError(r), resendNotice(r));
});

emailLogin.post("/login/email/verify", async (c) => {
  const email = await cookieEmail(c, OTP_COOKIE);
  if (!email) return c.redirect("/login/email");
  const { otp } = await readForm(c, otpForm);
  if (!/^\d{6}$/.test(otp)) return loginCodePage(c, email, "6桁の数字を入力してください。");
  const res = await c
    .get("auth")
    .api.signInEmailOTP({ body: { email, otp }, headers: authHeaders(c), asResponse: true });
  if (!res.ok) return loginCodePage(c, email, otpError((await apiError(res)).code));
  clearCookie(c, OTP_COOKIE);
  return redirectWithCookies(c, "/mypage", res.headers);
});

// 重要操作の前の本人確認（README「10分ルール」）。入口の requireFresh と続きの操作の保存は src/http/session.ts
import { Hono } from "hono";
import { maskEmail } from "../../domain/email.ts";
import { canUseEmailLogin, phoneOf, providerSchema, smsEnabled } from "../../domain/member.ts";
import { maskPhone } from "../../domain/phone.ts";
import { isFresh } from "../../domain/session.ts";
import {
  apiError,
  authHeaders,
  otpError,
  redirectUrl,
  redirectWithCookies,
  smsOtpError,
} from "../../http/auth-response.ts";
import type { AppEnv, C, Session } from "../../http/context.ts";
import { otpForm, readForm } from "../../http/forms.ts";
import { loadAccounts } from "../../http/member.ts";
import { render } from "../../http/render.ts";
import { emailWait, phoneWait, sendLoginCode, sendSmsCode } from "../../http/send-code.ts";
import { clearIntent, getSession, readIntent } from "../../http/session.ts";
import { codeBody, messageBody } from "../../http/views/pages.ts";
import { resendNotice, sendError } from "../../usecases/send-code.ts";
import { reauthBody } from "./views.ts";

export const reauth = new Hono<AppEnv>();

async function reauthMethods(c: C, s: Session) {
  const enabled = c.env.config.providers;
  const phone = phoneOf(s.user);
  const accounts = await loadAccounts(c);
  return {
    passkey: (await c.var.store.passkeys.count(s.user.id)) > 0,
    line: enabled.line && accounts.some((a) => a.providerId === "line"),
    google: enabled.google && accounts.some((a) => a.providerId === "google"),
    email: canUseEmailLogin(c.env.config, s.user) ? s.user.email : null,
    phone: smsEnabled(c.env.config) && phone ? maskPhone(phone) : null,
  };
}

// クエリのコードで引くので、Object.prototype の名前（constructor など）が当たらないよう Map にする
const REAUTH_ERRORS = new Map(
  Object.entries({
    access_denied: "本人確認がキャンセルされました。",
    signup_disabled: "登録されていないアカウントです。この会員に登録済みの方法を選んでください。",
    "signup disabled": "登録されていないアカウントです。この会員に登録済みの方法を選んでください。",
    stale: "本人確認が完了していません。もう一度お試しください。",
  }),
);

reauth.get("/reauth", async (c) => {
  const s = await getSession(c);
  if (!s) return c.redirect("/");
  const intent = await readIntent(c);
  if (!intent) return c.redirect("/mypage");
  const code = c.req.query("error");
  return render(
    c,
    "本人確認",
    reauthBody({
      purpose: intent.purpose,
      ...(await reauthMethods(c, s)),
      error: code ? (REAUTH_ERRORS.get(code) ?? "本人確認ができませんでした。もう一度お試しください。") : null,
    }),
    { passkey: true },
  );
});

reauth.get("/reauth/cancel", (c) => {
  clearIntent(c);
  return c.redirect("/mypage");
});

reauth.post("/reauth/:provider{line|google}", async (c) => {
  const provider = providerSchema.parse(c.req.param("provider"));
  const s = await getSession(c);
  if (!s || !(await readIntent(c))) return c.redirect("/mypage");
  if (!(await reauthMethods(c, s))[provider]) return c.redirect("/reauth");
  const res = await c.get("auth").api.signInSocial({
    // requestSignUp を付けないので、登録されていないアカウントでは会員を作らずエラーになる
    body: {
      provider,
      callbackURL: "/reauth/done",
      errorCallbackURL: "/reauth",
      // LINE の自動ログインを止め、ボタンを押すだけでは通らないようにする
      additionalParams: provider === "line" ? { disable_auto_login: "true" } : undefined,
    },
    headers: c.req.raw.headers,
    asResponse: true,
  });
  const url = await redirectUrl(res);
  if (!url) return c.redirect("/reauth?error=unknown");
  return redirectWithCookies(c, url, res.headers);
});

const reauthCodePage = async (c: C, email: string, error?: string | null, notice?: string | null) =>
  render(
    c,
    "本人確認",
    codeBody({
      heading: "本人確認コードの入力",
      destination: maskEmail(email),
      action: "/reauth/email/verify",
      resendAction: "/reauth/email",
      resendWait: await emailWait(c, email),
      backHref: "/reauth",
      error,
      notice,
    }),
    { status: error ? 400 : 200, resend: true },
  );

reauth.post("/reauth/email", async (c) => {
  const s = await getSession(c);
  if (!s || !(await readIntent(c))) return c.redirect("/mypage");
  const email = (await reauthMethods(c, s)).email;
  if (!email) return c.redirect("/reauth");
  const r = await sendLoginCode(c, email, "registered");
  return reauthCodePage(c, email, sendError(r), r.kind === "sent" ? "コードを送りました。" : resendNotice(r));
});

reauth.post("/reauth/email/verify", async (c) => {
  const s = await getSession(c);
  if (!s || !(await readIntent(c))) return c.redirect("/mypage");
  const email = (await reauthMethods(c, s)).email;
  if (!email) return c.redirect("/reauth");
  const { otp } = await readForm(c, otpForm);
  if (!/^\d{6}$/.test(otp)) return reauthCodePage(c, email, "6桁の数字を入力してください。");
  const res = await c
    .get("auth")
    .api.signInEmailOTP({ body: { email, otp }, headers: authHeaders(c), asResponse: true });
  if (!res.ok) return reauthCodePage(c, email, otpError((await apiError(res)).code));
  return redirectWithCookies(c, "/reauth/done", res.headers);
});

const reauthPhoneCode = async (c: C, phone: string, error?: string | null, notice?: string | null) =>
  render(
    c,
    "本人確認",
    codeBody({
      heading: "本人確認コードの入力",
      destination: maskPhone(phone),
      channel: "sms",
      action: "/reauth/phone/verify",
      resendAction: "/reauth/phone",
      resendWait: await phoneWait(c, phone),
      backHref: "/reauth",
      error,
      notice,
    }),
    { status: error ? 400 : 200, resend: true },
  );

reauth.post("/reauth/phone", async (c) => {
  const s = await getSession(c);
  if (!s || !(await readIntent(c))) return c.redirect("/mypage");
  const phone = phoneOf(s.user);
  if (!phone || !(await reauthMethods(c, s)).phone) return c.redirect("/reauth");
  const r = await sendSmsCode(c, phone, "registered");
  return reauthPhoneCode(c, phone, sendError(r), r.kind === "sent" ? "コードを送りました。" : resendNotice(r));
});

reauth.post("/reauth/phone/verify", async (c) => {
  const s = await getSession(c);
  if (!s || !(await readIntent(c))) return c.redirect("/mypage");
  const phone = phoneOf(s.user);
  if (!phone || !(await reauthMethods(c, s)).phone) return c.redirect("/reauth");
  const { otp } = await readForm(c, otpForm);
  if (!/^\d{6}$/.test(otp)) return reauthPhoneCode(c, phone, "6桁の数字を入力してください。");
  // 端末はログイン中のものなので、SMS のコードだけで本人確認する（新しいセッションができる）
  const res = await c
    .get("auth")
    .api.verifyPhoneNumber({ body: { phoneNumber: phone, code: otp }, headers: authHeaders(c), asResponse: true });
  if (!res.ok) return reauthPhoneCode(c, phone, smsOtpError((await apiError(res)).code));
  return redirectWithCookies(c, "/reauth/done", res.headers);
});

reauth.get("/reauth/done", async (c) => {
  const intent = await readIntent(c);
  const s = await getSession(c);
  if (!s) return c.redirect("/");
  if (!intent) return c.redirect("/mypage");
  if (s.user.id !== intent.uid) {
    clearIntent(c);
    return render(
      c,
      "操作を中止しました",
      messageBody({
        heading: "操作を中止しました",
        text: "別の会員情報でログインしたため、操作を中止しました。",
        href: "/mypage",
        link: "マイページへ",
      }),
    );
  }
  if (!isFresh(s.session.createdAt)) return c.redirect("/reauth?error=stale");
  // 本人確認の前のセッションを消し、端末一覧に同じ端末が2つ並ばないようにする
  if (intent.sid !== s.session.id) {
    await c.var.store.sessions.remove(intent.sid, s.user.id);
  }
  clearIntent(c);
  return c.redirect(intent.ret);
});

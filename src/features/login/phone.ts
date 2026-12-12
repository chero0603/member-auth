// 電話番号（SMS）でのログイン
import { Hono } from "hono";
import { isPlaceholderEmail } from "../../domain/email.ts";
import { mailEnabled, smsEnabled } from "../../domain/member.ts";
import { maskPhone, normalizePhone } from "../../domain/phone.ts";
import { apiError, authHeaders, redirectWithCookies, smsOtpError } from "../../http/auth-response.ts";
import { clearCookie, cookiePhone, setCodeCookie } from "../../http/code-cookies.ts";
import type { AppEnv, C } from "../../http/context.ts";
import { otpForm, PHONE_INVALID, phoneForm, readForm } from "../../http/forms.ts";
import { currentDeviceHash } from "../../http/member.ts";
import { render } from "../../http/render.ts";
import { phoneWait, sendLoginCode, sendSmsCode } from "../../http/send-code.ts";
import { getSession } from "../../http/session.ts";
import { codeBody, messageBody, phoneEntryBody } from "../../http/views/pages.ts";
import { turnstileToken } from "./forms.ts";
import { resendNotice, sendError } from "../../usecases/send-code.ts";
import { loginCodePage, OTP_COOKIE } from "./email.ts";

export const phoneLogin = new Hono<AppEnv>();

// 電話番号は解約後にほかの人へ割り当て直されることがあるため、SMS のコードだけで入れるのは
// 以前この会員でログインしたことのある端末に限る。新しい端末（機種変更後など）では、
// SMS のコードを確かめたうえで、登録済みのメールアドレスにもコードを送って確かめる。

const PHONE_COOKIE = "otp_phone";

/** この端末で、その会員が以前ログインしたことがあるか */
async function isKnownDevice(c: C, userId: string): Promise<boolean> {
  const hash = await currentDeviceHash(c);
  return hash !== null && (await c.var.store.devices.find(userId, hash)) !== null;
}

const phoneLoginEntry = (c: C, error?: string | null, phone?: string) => {
  const turnstileSiteKey = c.env.config.turnstileSiteKey;
  const turnstile = Boolean(turnstileSiteKey);
  return render(
    c,
    "電話番号でログイン",
    phoneEntryBody({
      heading: "電話番号でログイン",
      lead: "登録済みの携帯電話番号を入力してください。SMS で6桁のログインコードを送ります。",
      action: "/login/phone",
      backHref: "/",
      error,
      phone,
      turnstileSiteKey,
    }),
    { turnstile, status: error ? 400 : 200 },
  );
};

const phoneLoginCode = async (c: C, phone: string, error?: string | null, notice?: string | null) =>
  render(
    c,
    "ログインコードの入力",
    codeBody({
      heading: "ログインコードの入力",
      destination: maskPhone(phone),
      channel: "sms",
      action: "/login/phone/verify",
      resendAction: "/login/phone/resend",
      resendWait: await phoneWait(c, phone),
      backHref: "/login/phone",
      error,
      notice,
    }),
    { status: error ? 400 : 200, resend: true },
  );

phoneLogin.get("/login/phone", async (c) => {
  if (!smsEnabled(c.env.config)) return c.redirect("/");
  if (await getSession(c)) return c.redirect("/mypage");
  return phoneLoginEntry(c);
});

phoneLogin.post("/login/phone", async (c) => {
  if (!smsEnabled(c.env.config)) return c.redirect("/");
  const { phone: input, "cf-turnstile-response": token } = await readForm(c, phoneForm.extend(turnstileToken));
  const phone = normalizePhone(input);
  if (!phone) return phoneLoginEntry(c, PHONE_INVALID, input);
  if (!(await c.var.verifyTurnstile(token))) {
    return phoneLoginEntry(c, "確認が完了しませんでした。もう一度お試しください。", input);
  }
  const error = sendError(await sendSmsCode(c, phone, "entered", { onlyRegistered: true }));
  if (error) return phoneLoginEntry(c, error, input);
  await setCodeCookie(c, PHONE_COOKIE, phone);
  return c.redirect("/login/phone/code");
});

phoneLogin.get("/login/phone/code", async (c) => {
  const phone = await cookiePhone(c, PHONE_COOKIE);
  if (!phone) return c.redirect("/login/phone");
  return phoneLoginCode(c, phone);
});

phoneLogin.post("/login/phone/resend", async (c) => {
  const phone = await cookiePhone(c, PHONE_COOKIE);
  if (!phone) return c.redirect("/login/phone");
  const r = await sendSmsCode(c, phone, "entered", { onlyRegistered: true });
  return phoneLoginCode(c, phone, sendError(r), resendNotice(r));
});

phoneLogin.post("/login/phone/verify", async (c) => {
  const phone = await cookiePhone(c, PHONE_COOKIE);
  if (!phone) return c.redirect("/login/phone");
  const { otp } = await readForm(c, otpForm);
  if (!/^\d{6}$/.test(otp)) return phoneLoginCode(c, phone, "6桁の数字を入力してください。");
  const owner = await c.var.store.users.phoneOwner(phone);
  const known = owner ? await isKnownDevice(c, owner.id) : false;
  // 以前ログインした端末なら、SMS のコードだけでログインする（Better Auth がセッションを作る）
  const res = await c.get("auth").api.verifyPhoneNumber({
    body: { phoneNumber: phone, code: otp, disableSession: !known },
    headers: authHeaders(c),
    asResponse: true,
  });
  if (!res.ok) return phoneLoginCode(c, phone, smsOtpError((await apiError(res)).code));
  clearCookie(c, PHONE_COOKIE);
  if (known) return redirectWithCookies(c, "/mypage", res.headers);

  // 新しい端末: 登録済みのメールアドレスにもコードを送り、メールのコードでのログインに進む
  if (!owner || !mailEnabled(c.env.config) || !owner.emailVerified || isPlaceholderEmail(owner.email)) {
    return render(
      c,
      "ログインできませんでした",
      messageBody({
        heading: "ログインできませんでした",
        text: "新しい端末からは、電話番号だけではログインできません。LINE・Google・メールアドレスなど、ほかの登録済みの方法でログインしてください。",
        href: "/",
        link: "ログイン画面へ",
      }),
      { status: 400 },
    );
  }
  const error = sendError(await sendLoginCode(c, owner.email, "registered"));
  await setCodeCookie(c, OTP_COOKIE, owner.email);
  if (error) return loginCodePage(c, owner.email, error);
  return c.redirect("/login/email/code?from=phone");
});

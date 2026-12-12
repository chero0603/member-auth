// 電話番号の登録・変更（README「電話番号の付け替え」）
import { Hono } from "hono";
import { phoneOf, smsEnabled } from "../../domain/member.ts";
import { maskPhone, normalizePhone } from "../../domain/phone.ts";
import { apiError, smsOtpError } from "../../http/auth-response.ts";
import { clearCookie, cookiePhone, setCodeCookie } from "../../http/code-cookies.ts";
import type { AppEnv, C } from "../../http/context.ts";
import { otpForm, PHONE_INVALID, phoneForm, readForm } from "../../http/forms.ts";
import { applyPhone } from "../../http/member.ts";
import { render } from "../../http/render.ts";
import { phoneWait, sendSmsCode } from "../../http/send-code.ts";
import { requireFresh } from "../../http/session.ts";
import { codeBody, phoneEntryBody } from "../../http/views/pages.ts";
import { resendNotice, sendError } from "../../usecases/send-code.ts";

export const phoneChange = new Hono<AppEnv>();

const CHANGE_PHONE_COOKIE = "change_phone";

const phoneChangeEntry = (c: C, error?: string | null, phone?: string) =>
  render(
    c,
    "電話番号の登録・変更",
    phoneEntryBody({
      heading: "電話番号の登録・変更",
      lead: "SMS を受け取れる携帯電話番号を入力してください。入力した番号に6桁の確認コードを送ります。スマホを買い替えたときなどのログインや、ご連絡に使います。",
      action: "/phone/change",
      backHref: "/mypage",
      error,
      phone,
    }),
    { status: error ? 400 : 200 },
  );

const phoneChangeCode = async (c: C, phone: string, error?: string | null, notice?: string | null) =>
  render(
    c,
    "確認コードの入力",
    codeBody({
      heading: "確認コードの入力",
      destination: maskPhone(phone),
      channel: "sms",
      action: "/phone/change/verify",
      resendAction: "/phone/change/resend",
      resendWait: await phoneWait(c, phone),
      backHref: "/phone/change",
      error,
      notice,
    }),
    { status: error ? 400 : 200, resend: true },
  );

phoneChange.get("/phone/change", async (c) => {
  if (!smsEnabled(c.env.config)) return c.redirect("/mypage");
  const s = await requireFresh(c, "/phone/change", "電話番号の登録・変更");
  if (s instanceof Response) return s;
  return phoneChangeEntry(c);
});

phoneChange.post("/phone/change", async (c) => {
  if (!smsEnabled(c.env.config)) return c.redirect("/mypage");
  const s = await requireFresh(c, "/phone/change", "電話番号の登録・変更");
  if (s instanceof Response) return s;
  const { phone: input } = await readForm(c, phoneForm);
  const phone = normalizePhone(input);
  if (!phone) return phoneChangeEntry(c, PHONE_INVALID, input);
  if (phoneOf(s.user) === phone) return phoneChangeEntry(c, "今と同じ電話番号です。", input);
  // ほかの会員が登録している番号にも送る（解約後に割り当て直された番号を、今の持ち主が登録できるように）
  const error = sendError(await sendSmsCode(c, phone, "entered"));
  if (error) return phoneChangeEntry(c, error, input);
  await setCodeCookie(c, CHANGE_PHONE_COOKIE, phone);
  return c.redirect("/phone/change/code");
});

phoneChange.get("/phone/change/code", async (c) => {
  const s = await requireFresh(c, "/phone/change", "電話番号の登録・変更");
  if (s instanceof Response) return s;
  const phone = await cookiePhone(c, CHANGE_PHONE_COOKIE);
  if (!phone) return c.redirect("/phone/change");
  return phoneChangeCode(c, phone);
});

phoneChange.post("/phone/change/resend", async (c) => {
  const s = await requireFresh(c, "/phone/change", "電話番号の登録・変更");
  if (s instanceof Response) return s;
  const phone = await cookiePhone(c, CHANGE_PHONE_COOKIE);
  if (!phone) return c.redirect("/phone/change");
  const r = await sendSmsCode(c, phone, "entered");
  return phoneChangeCode(c, phone, sendError(r), resendNotice(r));
});

phoneChange.post("/phone/change/verify", async (c) => {
  const s = await requireFresh(c, "/phone/change", "電話番号の登録・変更");
  if (s instanceof Response) return s;
  const phone = await cookiePhone(c, CHANGE_PHONE_COOKIE);
  if (!phone) return c.redirect("/phone/change");
  const { otp } = await readForm(c, otpForm);
  if (!/^\d{6}$/.test(otp)) return phoneChangeCode(c, phone, "6桁の数字を入力してください。");
  // コードだけを確かめる（会員の更新は下で行う。Better Auth の更新は、ほかの会員が使っている番号を拒否するため）
  const res = await c
    .get("auth")
    .api.consumePhoneNumberOTP({ body: { phoneNumber: phone, code: otp }, asResponse: true });
  if (!res.ok) return phoneChangeCode(c, phone, smsOtpError((await apiError(res)).code));

  await applyPhone(c, s.user, phone);
  clearCookie(c, CHANGE_PHONE_COOKIE);
  return c.redirect("/mypage?done=phone");
});

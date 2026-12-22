// メールアドレスの登録・変更
import { Hono } from "hono";
import { maskEmail } from "../../domain/email.ts";
import { emailChangedMail } from "../../domain/mail.ts";
import { canUseEmailLogin, mailEnabled } from "../../domain/member.ts";
import { formatJst } from "../../domain/ua.ts";
import { recordMemberAction } from "../../http/actor.ts";
import { checkCode, otpError, redirectWithCookies } from "../../http/auth-response.ts";
import { clearCookie, cookieEmail, setCodeCookie } from "../../http/code-cookies.ts";
import type { AppEnv, C } from "../../http/context.ts";
import { emailForm, otpForm, readForm } from "../../http/forms.ts";
import { notifyMemberChangeTo, sendLater } from "../../http/member.ts";
import { render } from "../../http/render.ts";
import { emailWait, sendChangeCode } from "../../http/send-code.ts";
import { requireFresh } from "../../http/session.ts";
import { checkFields, codeField, errorOn, type FieldError, FIELDS, pageError } from "../../http/fields.ts";
import { codeBody, type CodeState, emailEntryBody } from "../../http/views/pages.ts";
import { resendNotice, sendError } from "../../usecases/send-code.ts";

export const emailChange = new Hono<AppEnv>();

const CHANGE_COOKIE = "change_email";

const emailChangeEntry = (c: C, errors: FieldError[] = [], email?: string) =>
  render(
    c,
    "メールアドレスの登録・変更",
    emailEntryBody({ heading: "メールアドレスの登録・変更", action: "/email/change", errors, email }),
    { status: errors.length ? 400 : 200, form: true },
  );

const emailChangeCode = async (c: C, email: string, state: CodeState = {}) =>
  render(
    c,
    "確認コードの入力",
    codeBody({
      heading: "確認コードの入力",
      destination: maskEmail(email),
      action: "/email/change/verify",
      resendAction: "/email/change/resend",
      resendWait: await emailWait(c, email),
      backHref: "/email/change",
      ...state,
    }),
    { status: state.errors?.length ? 400 : 200, resend: true, form: true },
  );

emailChange.get("/email/change", async (c) => {
  if (!mailEnabled(c.env.config)) return c.redirect("/mypage");
  const s = await requireFresh(c, "/email/change", "メールアドレスの登録・変更");
  if (s instanceof Response) return s;
  return emailChangeEntry(c);
});

emailChange.post("/email/change", async (c) => {
  if (!mailEnabled(c.env.config)) return c.redirect("/mypage");
  const s = await requireFresh(c, "/email/change", "メールアドレスの登録・変更");
  if (s instanceof Response) return s;
  const { email: newEmail } = await readForm(c, emailForm);
  const invalid = checkFields([FIELDS.email], { email: newEmail });
  if (invalid.length) return emailChangeEntry(c, invalid, newEmail);
  if (newEmail === s.user.email.toLowerCase()) {
    return emailChangeEntry(c, errorOn("email", "今と同じメールアドレスです。"), newEmail);
  }
  const error = sendError(await sendChangeCode(c, newEmail, "entered"));
  if (error) return emailChangeEntry(c, errorOn("email", error), newEmail);
  await setCodeCookie(c, CHANGE_COOKIE, newEmail);
  return c.redirect("/email/change/code");
});

emailChange.get("/email/change/code", async (c) => {
  const s = await requireFresh(c, "/email/change", "メールアドレスの登録・変更");
  if (s instanceof Response) return s;
  const email = await cookieEmail(c, CHANGE_COOKIE);
  if (!email) return c.redirect("/email/change");
  return emailChangeCode(c, email);
});

emailChange.post("/email/change/resend", async (c) => {
  const s = await requireFresh(c, "/email/change", "メールアドレスの登録・変更");
  if (s instanceof Response) return s;
  const email = await cookieEmail(c, CHANGE_COOKIE);
  if (!email) return c.redirect("/email/change");
  const r = await sendChangeCode(c, email, "known");
  return emailChangeCode(c, email, { errors: pageError(sendError(r)), notice: resendNotice(r) });
});

emailChange.post("/email/change/verify", async (c) => {
  const s = await requireFresh(c, "/email/change", "メールアドレスの登録・変更");
  if (s instanceof Response) return s;
  const newEmail = await cookieEmail(c, CHANGE_COOKIE);
  if (!newEmail) return c.redirect("/email/change");
  const { otp } = await readForm(c, otpForm);
  const invalid = checkFields([codeField("otp")], { otp });
  if (invalid.length) return emailChangeCode(c, newEmail, { errors: invalid, otp });
  const { res, err } = await checkCode(c, "member", () =>
    c.get("auth").api.changeEmailEmailOTP({ body: { newEmail, otp }, headers: c.req.raw.headers, asResponse: true }),
  );
  if (!res.ok) {
    const message =
      err.message === "Email already in use"
        ? "このメールアドレスは、すでに別の会員情報で使われています。"
        : otpError(err.code);
    return emailChangeCode(c, newEmail, { errors: errorOn("otp", message), otp });
  }
  clearCookie(c, CHANGE_COOKIE);
  await recordMemberAction(c, "account.change_email", s.user.id);
  // 前のアドレスに知らせる（乗っ取りで変えられたときに気づけるように）。確認済みの実アドレスだったときだけ
  if (canUseEmailLogin(c.env.config, s.user)) {
    sendLater(c)(
      emailChangedMail(c.env.config, s.user.email, formatJst(new Date()), maskEmail(newEmail)),
      "メールアドレスの変更通知",
    );
  }
  notifyMemberChangeTo(c, newEmail, "メールアドレス");
  return redirectWithCookies(c, "/mypage?done=email", res.headers);
});

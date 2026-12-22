// メールのコードでのログイン（送信・入力・再送・照合）。サービス管理者と事業者スタッフの画面で使う。
// コードを使えない人にも同じ応答（間違えた回数・有効期限を含む）を返し、コードは作るだけで送らない。
// 使える人かどうかを、画面から知らせないため
import { Hono } from "hono";
import type { ActorType } from "../domain/audit.ts";
import { maskEmail } from "../domain/email.ts";
import { checkCode, otpError, redirectWithCookies } from "./auth-response.ts";
import { clearCookie, cookieEmail, setCodeCookie } from "./code-cookies.ts";
import type { AppEnv, C, Services } from "./context.ts";
import { checkFields, errorOn, type FieldError, FIELDS, pageError } from "./fields.ts";
import { emailLoginForm, otpForm, readForm } from "./forms.ts";
import { render } from "./render.ts";
import { clientIp, NOTICE_OTP_TYPE } from "./send-code.ts";
import { codeBody, type CodeState } from "./views/pages.ts";
import { emailWait, resendNotice, sendEmailCode, sendError } from "../usecases/send-code.ts";

/** コードを作って送る・照合する Better Auth の API（管理者と事業者スタッフで同じ形） */
type CodeApi = Pick<
  Services["adminAuth"]["api"],
  "sendVerificationOTP" | "createVerificationOTP" | "signInEmailOTP" | "checkVerificationOTP"
>;

/** 系統ごとの違い */
export type CodeLogin = {
  /** ログインの画面のパス（例: /admin/login）。コードの入力は `${path}/code` */
  path: string;
  /**
   * 誰のログインか。確認コードの計測のロールにし、回数制限の記録での宛先の前と Cookie の名前にも付ける
   * （同じアドレスの会員のログインとは、分けて数える）
   */
  role: Exclude<ActorType, "member">;
  canUseCode: (c: C, email: string) => Promise<boolean>;
  api: (c: C) => CodeApi;
  loginPage: (c: C, errors?: FieldError[], email?: string) => Promise<Response>;
  /** 照合に通ったあとに進む先 */
  done: string;
};

/** コードを送る。使えない人の分（allowed が false）は、ログインに使えない種類のコードを作るだけで送らない */
const send = (api: CodeApi, email: string, allowed: boolean): Promise<unknown> =>
  allowed
    ? api.sendVerificationOTP({ body: { email, type: "sign-in" } })
    : api.createVerificationOTP({ body: { email, type: NOTICE_OTP_TYPE } });

const verify = (c: C, api: CodeApi, email: string, otp: string, allowed: boolean): Promise<Response> =>
  allowed
    ? api.signInEmailOTP({ body: { email, otp }, headers: c.req.raw.headers, asResponse: true })
    : api.checkVerificationOTP({ body: { email, type: NOTICE_OTP_TYPE, otp }, asResponse: true });

export function codeLogin(o: CodeLogin) {
  const routes = new Hono<AppEnv>();
  const cookie = `${o.role}_otp_email`;
  const throttleName = (email: string) => `${o.role}:${email}`;
  const sendCode = (c: C, email: string) =>
    sendEmailCode(
      c.var.store.throttle,
      throttleName(email),
      clientIp(c),
      async () => send(o.api(c), email, await o.canUseCode(c, email)),
      c.var.emit,
      "known",
      c.var.countFor(o.role),
    );
  const codePage = async (c: C, email: string, state: CodeState = {}) =>
    render(
      c,
      "認証コードの入力",
      codeBody({
        heading: "認証コードの入力",
        destination: maskEmail(email),
        action: `${o.path}/verify`,
        resendAction: `${o.path}/resend`,
        resendWait: await emailWait(c.var.store.throttle, throttleName(email)),
        backHref: o.path,
        ...state,
      }),
      { status: state.errors?.length ? 400 : 200, resend: true, form: true },
    );

  routes.post(o.path, async (c) => {
    const { email, "cf-turnstile-response": token } = await readForm(c, emailLoginForm);
    const invalid = checkFields([FIELDS.email], { email });
    if (invalid.length) return o.loginPage(c, invalid, email);
    if (!(await c.var.verifyTurnstile(token)))
      return o.loginPage(c, pageError("確認が完了しませんでした。もう一度お試しください。"), email);
    const error = sendError(await sendCode(c, email));
    if (error) return o.loginPage(c, errorOn("email", error), email);
    await setCodeCookie(c, cookie, email);
    return c.redirect(`${o.path}/code`);
  });

  routes.get(`${o.path}/code`, async (c) => {
    const email = await cookieEmail(c, cookie);
    return email ? codePage(c, email) : c.redirect(o.path);
  });

  routes.post(`${o.path}/resend`, async (c) => {
    const email = await cookieEmail(c, cookie);
    if (!email) return c.redirect(o.path);
    const result = await sendCode(c, email);
    return codePage(c, email, { errors: pageError(sendError(result)), notice: resendNotice(result) });
  });

  routes.post(`${o.path}/verify`, async (c) => {
    const email = await cookieEmail(c, cookie);
    if (!email) return c.redirect(o.path);
    const { otp } = await readForm(c, otpForm);
    const invalid = checkFields([FIELDS.otp], { otp });
    if (invalid.length) return codePage(c, email, { errors: invalid, otp });
    const allowed = await o.canUseCode(c, email);
    const { res, err } = await checkCode(c, o.role, () => verify(c, o.api(c), email, otp, allowed));
    if (!allowed || !res.ok) {
      const code = res.ok || err.code === "USER_NOT_FOUND" ? "INVALID_OTP" : err.code;
      return codePage(c, email, { errors: errorOn("otp", otpError(code)), otp });
    }
    clearCookie(c, cookie);
    return redirectWithCookies(c, o.done, res.headers);
  });
  return routes;
}

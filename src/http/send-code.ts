// 確認コードの送信（src/usecases/send-code.ts）を画面から呼ぶ。
// 送信は c.var.auth.sendCode を通し、送れなかったときに例外が usecases に届くようにする（src/infra/auth.ts）
import {
  emailWait as emailWaitOf,
  phoneWait as phoneWaitOf,
  sendEmailCode,
  sendSmsCode as sendSms,
} from "../usecases/send-code.ts";
import type { C } from "./context.ts";

const clientIp = (c: C) => c.req.header("cf-connecting-ip") ?? "unknown";

/** ログイン・本人確認のコードをメールで送る */
export const sendLoginCode = (c: C, email: string) =>
  sendEmailCode(
    c.var.store.throttle,
    email,
    clientIp(c),
    // 登録の有無にかかわらず同じ応答になる（未登録なら初回ログインで会員を作る）
    () =>
      c.var.auth.sendCode(() =>
        c.var.auth.api.sendVerificationOTP({ body: { email, type: "sign-in" }, headers: c.req.raw.headers }),
      ),
    "コード送信に失敗しました",
  );

/** メールアドレスの登録・変更のコードを、新しいアドレスに送る */
export const sendChangeCode = (c: C, newEmail: string) =>
  sendEmailCode(
    c.var.store.throttle,
    newEmail,
    clientIp(c),
    // ほかの会員が使っているアドレスでも同じ応答（コードは送られない）
    () =>
      c.var.auth.sendCode(() =>
        c.var.auth.api.requestEmailChangeEmailOTP({ body: { newEmail }, headers: c.req.raw.headers }),
      ),
    "確認コードの送信に失敗しました",
  );

/**
 * SMS で確認コードを送る（送信は Better Auth の電話番号プラグイン → src/infra/sms.ts）。
 * onlyRegistered なら、登録されていない番号には送らない（費用と迷惑の防止。画面の応答は同じにする）
 */
export const sendSmsCode = (c: C, phone: string, opts: { onlyRegistered?: boolean } = {}) =>
  sendSms(
    c.var.store.throttle,
    phone,
    clientIp(c),
    () =>
      c.var.auth.sendCode(() =>
        c.var.auth.api.sendPhoneNumberOTP({ body: { phoneNumber: phone }, headers: c.req.raw.headers }),
      ),
    opts.onlyRegistered ? async () => (await c.var.store.users.phoneOwner(phone)) !== null : undefined,
  );

/** そのメールアドレスに次のコードを送れるまでの秒数（再送ボタンに出す） */
export const emailWait = (c: C, email: string) => emailWaitOf(c.var.store.throttle, email);

/** その電話番号に次のコードを送れるまでの秒数（再送ボタンに出す） */
export const phoneWait = (c: C, phone: string) => phoneWaitOf(c.var.store.throttle, phone);

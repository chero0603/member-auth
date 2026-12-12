// 確認コードの送信（src/usecases/send-code.ts）を画面から呼ぶ。
// 送信は c.var.auth.sendCode を通し、送れなかったときに例外が usecases に届くようにする（src/infra/auth.ts）
import {
  emailWait as emailWaitOf,
  phoneWait as phoneWaitOf,
  type Destination,
  sendEmailCode,
  sendSmsCode as sendSms,
} from "../usecases/send-code.ts";
import type { C } from "./context.ts";

const clientIp = (c: C) => c.req.header("cf-connecting-ip") ?? "unknown";

/** ログイン・本人確認のコードをメールで送る。to は送り先の種類（src/usecases/send-code.ts の Destination） */
export const sendLoginCode = (c: C, email: string, to: Destination) =>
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
    to,
  );

/** メールアドレスの登録・変更のコードを、新しいアドレスに送る。to は送り先の種類（再送なら known） */
export const sendChangeCode = (c: C, newEmail: string, to: Destination) =>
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
    to,
  );

/**
 * SMS で確認コードを送る（送信は Better Auth の電話番号プラグイン → src/infra/sms.ts）。to は送り先の種類
 * （src/usecases/send-code.ts の Destination）。
 * onlyRegistered なら、登録されていない番号には送らない（費用と迷惑の防止。画面の応答は同じにする）。
 * そのときは送信の終わりを待たず（Better Auth がバックグラウンドで送る）、送れなくても画面の応答を変えない。
 * 送れなかったことを知らせると、登録済みの番号かどうかがエラーと応答時間で分かってしまうため
 */
export const sendSmsCode = (c: C, phone: string, to: Destination, opts: { onlyRegistered?: boolean } = {}) => {
  const send = () => c.var.auth.api.sendPhoneNumberOTP({ body: { phoneNumber: phone }, headers: c.req.raw.headers });
  return opts.onlyRegistered
    ? sendSms(
        c.var.store.throttle,
        phone,
        clientIp(c),
        send,
        to,
        async () => (await c.var.store.users.phoneOwner(phone)) !== null,
      )
    : sendSms(c.var.store.throttle, phone, clientIp(c), () => c.var.auth.sendCode(send), to);
};

/** そのメールアドレスに次のコードを送れるまでの秒数（再送ボタンに出す） */
export const emailWait = (c: C, email: string) => emailWaitOf(c.var.store.throttle, email);

/** その電話番号に次のコードを送れるまでの秒数（再送ボタンに出す） */
export const phoneWait = (c: C, phone: string) => phoneWaitOf(c.var.store.throttle, phone);

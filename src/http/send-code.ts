// 確認コードの送信（src/usecases/send-code.ts）を画面から呼ぶ。
// 送信は c.var.auth.sendCode を通し、送れなかったときに例外が usecases に届くようにする（src/infra/auth.ts）
import { signUpTakenMail } from "../domain/mail.ts";
import { limitKeyIp } from "../domain/throttle.ts";
import { emailWait as emailWaitOf, type Destination, sendEmailCode } from "../usecases/send-code.ts";
import type { C } from "./context.ts";

/** 回数制限に使う、リクエストの送り元の IP アドレス（Cloudflare が付ける。IPv6 は /64 にまとめる） */
export const clientIp = (c: C) => limitKeyIp(c.req.header("cf-connecting-ip") ?? "unknown");

/** ログイン・本人確認のコードをメールで送る。to は送り先の種類（src/usecases/send-code.ts の Destination） */
export const sendLoginCode = (c: C, email: string, to: Destination) =>
  sendEmailCode(
    c.var.store.throttle,
    email,
    clientIp(c),
    // 登録の有無にかかわらず同じ応答になる（未登録なら、コードを確かめたあと新規登録へ進む）
    () =>
      c.var.auth.sendCode(() =>
        c.var.auth.api.sendVerificationOTP({ body: { email, type: "sign-in" }, headers: c.req.raw.headers }),
      ),
    c.var.emit,
    to,
    c.var.countFor("member"),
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
    c.var.emit,
    to,
    c.var.countFor("member"),
  );

/** 送らないコードの種類（sendSignUpTakenNotice で作り、新規登録の確かめの画面で確かめる） */
export const NOTICE_OTP_TYPE = "email-verification";

/**
 * 新規登録で入力したメールアドレスがほかの会員のものだったとき、コードの代わりにお知らせを送る（docs/rules.md「会員登録の流れ」）。
 * 画面の応答を会員のいないアドレスと同じにするため、確認コードと同じ回数制限に数え、コードは作るが送らない
 * （確かめの画面で、間違えた回数・有効期限の応答も同じになるように）。作るコードは、会員本人の認証コードとは別の種類
 * （このアプリでは使っていない email-verification）にし、本人の認証コードを上書きしない。provider は登録を始めた方法
 */
export const sendSignUpTakenNotice = (c: C, email: string, provider: "LINE" | "Google", to: Destination) =>
  sendEmailCode(
    c.var.store.throttle,
    email,
    clientIp(c),
    async () => {
      await c.var.auth.api.createVerificationOTP({ body: { email, type: NOTICE_OTP_TYPE } });
      await c.var.sendMail(signUpTakenMail(c.env.config, email, provider));
    },
    c.var.emit,
    to,
    c.var.countFor("member"),
  );

/** そのメールアドレスに次のコードを送れるまでの秒数（再送ボタンに出す） */
export const emailWait = (c: C, email: string) => emailWaitOf(c.var.store.throttle, email);

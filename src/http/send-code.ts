// 確認コードの送信（src/usecases/send-code.ts）を画面から呼ぶ。
// 送信は c.var.auth.sendCode を通し、送れなかったときに例外が usecases に届くようにする（src/infra/auth.ts）
import { emailWait as emailWaitOf, type Destination, sendEmailCode } from "../usecases/send-code.ts";
import type { C } from "./context.ts";

/** 回数制限に使う、リクエストの送り元の IP アドレス */
export const clientIp = (c: C) => c.req.header("cf-connecting-ip") ?? "unknown";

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

/** そのメールアドレスに次のコードを送れるまでの秒数（再送ボタンに出す） */
export const emailWait = (c: C, email: string) => emailWaitOf(c.var.store.throttle, email);

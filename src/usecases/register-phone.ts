// 電話番号の登録・変更（docs/rules.md「ほかの会員が登録している電話番号は受け付けない」）
import type { AppConfig } from "../config.ts";
import { phoneChangedMail, type Mail } from "../domain/mail.ts";
import { canUseEmailLogin, phoneOf, type Member } from "../domain/member.ts";
import { maskPhone } from "../domain/phone.ts";
import { formatJst } from "../domain/ua.ts";

/** 会員の電話番号の記録（src/infra/db/users.ts） */
type PhoneStore = {
  /** ほかの会員が登録している番号なら登録せず false */
  savePhone(userId: string, phone: string, now: Date): Promise<boolean>;
};

type Deps = {
  users: PhoneStore;
  config: AppConfig;
  /** メールを送る。失敗しても登録は取り消さない。what は失敗したときにログに出す名前 */
  notify: (mail: Mail, what: string) => void;
};

/**
 * 電話番号を会員に登録する。持ち主を確かめられないので、ほかの会員が登録している番号は受け付けず（"taken"）、
 * 前の会員からも外さない。登録できたら、乗っ取りで差し替えられたときに気づけるよう、本人にメールで知らせる
 */
export async function registerPhone(
  { users, config, notify }: Deps,
  user: Member,
  phone: string,
): Promise<"saved" | "taken"> {
  const now = new Date();
  if (!(await users.savePhone(user.id, phone, now))) return "taken";
  notifyPhoneChange({ config, notify }, user, phone, now);
  return "saved";
}

export function notifyPhoneChange(
  { config, notify }: Pick<Deps, "config" | "notify">,
  user: Member,
  phone: string,
  now: Date,
) {
  if (canUseEmailLogin(config, user)) {
    notify(
      phoneChangedMail(config, user.email, formatJst(now), maskPhone(phone), !phoneOf(user)),
      "電話番号の変更通知",
    );
  }
}

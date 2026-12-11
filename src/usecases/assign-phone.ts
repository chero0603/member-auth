// 電話番号の付け替え（README「電話番号の付け替え」）
import type { AppConfig } from "../config.ts";
import { isPlaceholderEmail } from "../domain/email.ts";
import { phoneChangedMail, phoneReleasedMail, type Mail } from "../domain/mail.ts";
import { canUseEmailLogin, mailEnabled, phoneOf, type Member, type PhoneOwner } from "../domain/member.ts";
import { maskPhone } from "../domain/phone.ts";
import { formatJst } from "../domain/ua.ts";

/** 会員の電話番号の記録（src/infra/db/users.ts） */
type PhoneStore = {
  otherPhoneOwner(phone: string, userId: string): Promise<PhoneOwner | null>;
  assignPhone(userId: string, phone: string, now: Date): Promise<void>;
};

type Deps = {
  users: PhoneStore;
  config: AppConfig;
  /** メールを送る。失敗しても登録は取り消さない。what は失敗したときにログに出す名前 */
  notify: (mail: Mail, what: string) => void;
};

/**
 * SMS で確認できた電話番号を会員に登録する。SMS を受け取れた人を今の持ち主とみなし、
 * ほかの会員に登録されていれば外して付け替える（解約後に割り当て直された番号のため）。
 * 本人と、番号を外された会員にメールで知らせる。
 */
export async function assignPhone({ users, config, notify }: Deps, user: Member, phone: string) {
  const previous = await users.otherPhoneOwner(phone, user.id);
  const now = new Date();
  await users.assignPhone(user.id, phone, now);
  if (canUseEmailLogin(config, user)) {
    notify(
      phoneChangedMail(config, user.email, formatJst(now), maskPhone(phone), !phoneOf(user)),
      "電話番号の変更通知",
    );
  }
  if (previous && mailEnabled(config) && previous.emailVerified && !isPlaceholderEmail(previous.email)) {
    notify(phoneReleasedMail(config, previous.email, formatJst(now), maskPhone(phone)), "電話番号の解除通知");
  }
}

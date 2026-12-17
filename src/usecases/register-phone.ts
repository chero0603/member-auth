// 電話番号の登録・変更（docs/rules.md「ほかの会員が登録している電話番号は受け付けない」）
import type { AppConfig } from "../config.ts";
import { memberChangedMail, type Mail } from "../domain/mail.ts";
import { canUseEmailLogin, type Member } from "../domain/member.ts";
import { formatJst } from "../domain/ua.ts";

/** 会員の電話番号の記録（src/infra/db/users.ts） */
type PhoneStore = {
  /** ほかの会員が登録している番号なら登録せず false */
  savePhone(userId: string, phone: string, now: Date): Promise<boolean>;
};

type Deps = { users: PhoneStore };
type NotificationDeps = {
  config: AppConfig;
  /** メールを送る。失敗しても登録は取り消さない。what は失敗したときにログに出す名前 */
  notify: (mail: Mail, what: string) => void;
};

/** 電話番号を登録し、ほかの会員が使っている番号なら変更せず "taken" を返す */
export async function registerPhone({ users }: Deps, user: Member, phone: string): Promise<"saved" | "taken"> {
  const now = new Date();
  if (!(await users.savePhone(user.id, phone, now))) return "taken";
  return "saved";
}

export function notifyPhoneChange({ config, notify }: NotificationDeps, user: Member, now: Date) {
  if (canUseEmailLogin(config, user)) {
    notify(memberChangedMail(config, user.email, formatJst(now), "電話番号"), "会員情報の変更通知");
  }
}

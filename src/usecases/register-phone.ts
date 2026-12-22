// 電話番号の登録（docs/rules.md「ほかの会員が登録している電話番号は受け付けない」）
import type { AppConfig } from "../config.ts";
import { memberChangedMail, type Mail } from "../domain/mail.ts";
import { canUseEmailLogin, type Member } from "../domain/member.ts";
import { formatJst } from "../domain/ua.ts";

/** 会員の電話番号の記録（src/infra/db/users.ts） */
type PhoneStore = {
  /** もう番号があるか、ほかの会員が登録している番号なら、登録せず false */
  savePhone(userId: string, phone: string, now: Date): Promise<boolean>;
  /** 自分（userId）を除き、ほかの会員が登録している番号か */
  phoneTaken(phone: string, userId: string): Promise<boolean>;
};

type Deps = { users: PhoneStore };
type NotificationDeps = {
  config: AppConfig;
  /** メールを送る。失敗しても登録は取り消さない。what は失敗したときにログに出す名前 */
  notify: (mail: Mail, what: string) => void;
};

/** "taken" はほかの会員の番号、"registered" は同時に送ったほかの画面で登録が済んだとき（どちらも番号を変えない） */
export type PhoneResult = "saved" | "taken" | "registered";

/** 電話番号の無い会員の番号を登録する */
export async function registerPhone({ users }: Deps, user: Member, phone: string): Promise<PhoneResult> {
  if (await users.savePhone(user.id, phone, new Date())) return "saved";
  return (await users.phoneTaken(phone, user.id)) ? "taken" : "registered";
}

export function notifyPhoneChange({ config, notify }: NotificationDeps, user: Member, now: Date) {
  if (canUseEmailLogin(config, user)) {
    notify(memberChangedMail(config, user.email, formatJst(now), "電話番号"), "会員情報の変更通知");
  }
}

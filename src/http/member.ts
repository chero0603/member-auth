// 会員の情報を、画面のために読む・変える共通の処理
import { sha256 } from "../domain/hash.ts";
import { accountRegisteredMail, memberChangedMail, type Mail, type MemberChange } from "../domain/mail.ts";
import { canUseEmailLogin, type LinkedAccount, type Member } from "../domain/member.ts";
import { deviceCookieName } from "../domain/session.ts";
import { formatJst } from "../domain/ua.ts";
import { registerPhone, notifyPhoneChange } from "../usecases/register-phone.ts";
import { limitTakenCheck } from "../usecases/taken-check.ts";
import type { C } from "./context.ts";
import { clientIp } from "./send-code.ts";

/** 登録済みのログイン方法（LINE・Google） */
export async function loadAccounts(c: C): Promise<LinkedAccount[]> {
  return c.get("auth").api.listUserAccounts({ headers: c.req.raw.headers });
}

/** この端末（端末の識別 Cookie）のハッシュ。Cookie が無いか、壊れていて読めなければ null */
export async function currentDeviceHash(c: C): Promise<string | null> {
  const raw = c.req.header("cookie")?.match(new RegExp(`(?:^|;\\s*)${deviceCookieName(c.env.config)}=([^;]+)`))?.[1];
  const id = raw ? decodeCookieValue(raw) : null;
  return id ? sha256(id) : null;
}

/** Cookie の値のパーセントエンコードを戻す。戻せない値（書き換えられて壊れた Cookie など）は null */
function decodeCookieValue(raw: string): string | null {
  try {
    return decodeURIComponent(raw);
  } catch {
    return null;
  }
}

/** メールを後ろで送る。失敗しても画面の操作は続ける（what は失敗したときにログに出す名前） */
export const sendLater = (c: C) => (mail: Mail, what: string) =>
  c.executionCtx.waitUntil(
    c.var.queueMail(mail).catch((e) => {
      const reason = e instanceof Error ? e.name : "UnknownError";
      console.error(`${what}を送信待ちに保存できませんでした`, reason);
    }),
  );

/** 電話番号を会員に登録する（src/usecases/register-phone.ts）。ほかの会員の番号なら "taken"。通知のメールは後ろで送る */
export async function applyPhone(c: C, user: Member, phone: string): Promise<"saved" | "taken"> {
  const result = await registerPhone({ users: c.var.store.users }, user, phone);
  if (result === "saved") notifyPhone(c, user);
  return result;
}

/** 確認済みのメールアドレスへ、変更完了を知らせる */
export function notifyMemberChange(c: C, user: Member, change: MemberChange, now = new Date()) {
  if (!canUseEmailLogin(c.env.config, user)) return;
  notifyMemberChangeTo(c, user.email, change, now);
}

/** メールアドレスを変えたあと、新しい確認済みアドレスへ変更完了を知らせる */
export function notifyMemberChangeTo(c: C, email: string, change: MemberChange, now = new Date()) {
  sendLater(c)(memberChangedMail(c.env.config, email, formatJst(now), change), "会員情報の変更通知");
}

/** 会員登録が完了したとき、確認済みメールアドレスへ知らせる */
export function notifyRegistrationComplete(c: C, email: string, now = new Date()) {
  sendLater(c)(accountRegisteredMail(c.env.config, email, formatJst(now)), "会員登録完了通知");
}

/** 電話番号の変更など、登録済みの連絡先更新を知らせる */
function notifyPhone(c: C, user: Member, now = new Date()) {
  notifyPhoneChange({ config: c.env.config, notify: sendLater(c) }, user, now);
}

/** ほかの会員のものかを確かめる前の回数制限（src/usecases/taken-check.ts）。確かめてよければ null、上限なら画面に出す文 */
export const takenCheckLimit = (c: C) => limitTakenCheck(c.var.store.throttle, clientIp(c));

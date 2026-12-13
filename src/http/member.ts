// 会員の情報を、画面のために読む・変える共通の処理
import { sha256 } from "../domain/hash.ts";
import type { Mail } from "../domain/mail.ts";
import type { LinkedAccount, Member } from "../domain/member.ts";
import { deviceCookieName } from "../domain/session.ts";
import { registerPhone } from "../usecases/register-phone.ts";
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
  c.executionCtx.waitUntil(c.var.sendMail(mail).catch((e) => console.error(`${what}の送信に失敗しました`, e)));

/** 電話番号を会員に登録する（src/usecases/register-phone.ts）。ほかの会員の番号なら "taken"。通知のメールは後ろで送る */
export const applyPhone = (c: C, user: Member, phone: string) =>
  registerPhone({ users: c.var.store.users, config: c.env.config, notify: sendLater(c) }, user, phone);

/** ほかの会員のものかを確かめる前の回数制限（src/usecases/taken-check.ts）。確かめてよければ null、上限なら画面に出す文 */
export const takenCheckLimit = (c: C) => limitTakenCheck(c.var.store.throttle, clientIp(c));

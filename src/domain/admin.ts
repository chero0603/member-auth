// サービス管理者の規則（docs/rules.md「サービス管理者」）
import { isFresh } from "./session.ts";

/** 招待・パスキーのやり直しから、パスキーを登録するまでの日数 */
export const ADMIN_INVITE_DAYS = 7;

/** registered はパスキーがあるか。inviteExpiresAt は、招待かやり直しから、パスキーを登録するまでの期限 */
type AdminAccount = { registered: boolean; inviteExpiresAt: Date | null; disabledAt: Date | null };
type AdminSession = {
  user: { disabledAt?: Date | null | undefined };
  session: { createdAt: Date; passkeyId?: string | null | undefined };
};

export type AdminStatus = "active" | "invited" | "expired" | "disabled";

/** active = パスキーを登録した管理者、invited = 登録待ち、expired = 登録しないまま期限切れ */
export function adminStatus(admin: AdminAccount, now = Date.now()): AdminStatus {
  if (admin.disabledAt) return "disabled";
  if (admin.registered) return "active";
  return admin.inviteExpiresAt && admin.inviteExpiresAt.getTime() > now ? "invited" : "expired";
}

/** メールのコードを使えるか。使えるのは、期限内にパスキーを登録するときだけで、登録したあとは使えない */
export const canRegisterAsAdmin = (admin: AdminAccount | null, now = Date.now()) =>
  admin !== null && adminStatus(admin, now) === "invited";

/**
 * 次にしてもらうこと。login = ログイン、passkey = パスキーの登録、ready = 管理の操作ができる。
 * メールのコードだけのログインは、パスキーを登録するための 10 分間だけ有効
 */
export function adminStep(current: AdminSession | null, now = Date.now()): "login" | "passkey" | "ready" {
  if (!current || current.user.disabledAt) return "login";
  if (current.session.passkeyId) return "ready";
  return isFresh(current.session.createdAt, now) ? "passkey" : "login";
}

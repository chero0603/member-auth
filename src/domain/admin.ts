// サービス管理者の規則（docs/rules.md「サービス管理者」）
import { isFresh } from "./session.ts";

export const ADMIN_INVITE_DAYS = 7;
/** 操作の記録を残す日数 */
export const AUDIT_LOG_DAYS = 365;

type AdminAccount = { emailVerified: boolean; inviteExpiresAt: Date | null; disabledAt: Date | null };
type AdminSession = {
  user: { disabledAt?: Date | null | undefined };
  session: { createdAt: Date; passkeyVerified: boolean };
};

export type AdminStatus = "active" | "invited" | "expired" | "disabled";

export function adminStatus(admin: AdminAccount, now = Date.now()): AdminStatus {
  if (admin.disabledAt) return "disabled";
  if (admin.emailVerified) return "active";
  return admin.inviteExpiresAt && admin.inviteExpiresAt.getTime() > now ? "invited" : "expired";
}

/** ログインのコードを送ってよいか（参加済みか、期限内の招待） */
export const canSignInAsAdmin = (admin: AdminAccount | null, now = Date.now()) =>
  admin !== null && ["active", "invited"].includes(adminStatus(admin, now));

/**
 * 次にしてもらうこと。login = メールのコードから、passkey = パスキーの登録か確認、ready = 管理の操作ができる。
 * メールのコードだけのログインは、パスキーに進むための 10 分間だけ有効
 */
export function adminStep(current: AdminSession | null, now = Date.now()): "login" | "passkey" | "ready" {
  if (!current || current.user.disabledAt) return "login";
  if (current.session.passkeyVerified) return "ready";
  return isFresh(current.session.createdAt, now) ? "passkey" : "login";
}

/** 操作の記録に残す操作と、画面での呼び名 */
export const AUDIT_ACTIONS = {
  "admin.invite": "管理者を招待",
  "admin.cancel_invite": "管理者の招待を取り消し",
  "admin.disable": "管理者を停止",
  "admin.reset_passkey": "管理者のパスキーをやり直し",
} as const;
export type AuditAction = keyof typeof AUDIT_ACTIONS;

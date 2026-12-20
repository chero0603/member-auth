// サービス管理者の規則（docs/rules.md「サービス管理者」）
import { isFresh } from "./session.ts";

/** 招待・パスキーのやり直しから、パスキーを登録するまでの日数 */
export const ADMIN_INVITE_DAYS = 7;
/** 操作の記録を残す日数 */
export const AUDIT_LOG_DAYS = 365;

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

/** 操作の記録に残す操作と、画面での呼び名 */
export const AUDIT_ACTIONS = {
  "admin.invite": "管理者を招待",
  "admin.cancel_invite": "管理者の招待を取り消し",
  "admin.disable": "管理者を停止",
  "admin.reset_passkey": "管理者のパスキーをやり直し",
  "tenant.create": "事業者を作成",
  "tenant.invite": "事業者の代表者を招待",
  "tenant.cancel_invite": "事業者の招待を取り消し",
  "tenant.disable": "事業者を停止",
  "tenant.enable": "事業者を再開",
  "staff.invite": "スタッフを招待",
  "staff.cancel_invite": "スタッフの招待を取り消し",
  "staff.change_role": "スタッフの役割を変更",
  "staff.remove": "スタッフを解除",
  "member.change_email": "会員のメールアドレスを変更",
  "member.remove_phone": "会員の電話番号を外す",
  "member.suspend": "会員の利用を停止",
  "member.resume": "会員の利用を再開",
} as const;
export type AuditAction = keyof typeof AUDIT_ACTIONS;

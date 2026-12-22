// 操作の記録（監査ログ）の規則（docs/rules.md「サービス管理者」の「操作の記録を残す。」と、
// 「設計書からの変更点・実装で決めたこと」の「会員の操作を記録し、マイページで見せる。」）。
// 誰が（会員・管理者・スタッフの別と ID）・いつ・何を・対象の ID・端末の種類を残す。IP アドレスと連絡先は残さない

/** 操作の記録を残す日数（退会した会員の記録も同じ） */
export const AUDIT_LOG_DAYS = 365;

/** マイページの「最近の操作」に出す件数（新しい順） */
export const MEMBER_HISTORY_SIZE = 20;

/** 操作した人の種類 */
export const ACTOR_TYPE_IDS = ["member", "admin", "staff"] as const;
export type ActorType = (typeof ACTOR_TYPE_IDS)[number];
/** 操作した人の種類の、画面での呼び名 */
export const ACTOR_TYPES: Record<ActorType, string> = { member: "会員", admin: "管理者", staff: "スタッフ" };

/** 操作した人。device は User-Agent から作った端末名（src/domain/ua.ts の deviceLabel） */
export type Actor = { type: ActorType; id: string; device: string };

/** 一覧の絞り込み。role は操作した人の種類、user は操作した人か対象の ID（完全一致） */
export type AuditFilter = { role?: ActorType | undefined; user?: string | undefined };

/** 対象の ID が指すもの */
type TargetType = "admin" | "tenant" | "invitation" | "staff" | "member";

/** 操作の記録に残す操作と、画面での呼び名・対象の種類 */
export const AUDIT_ACTIONS = {
  "admin.invite": { label: "管理者を招待", target: "admin" },
  "admin.cancel_invite": { label: "管理者の招待を取り消し", target: "admin" },
  "admin.disable": { label: "管理者を停止", target: "admin" },
  "admin.reset_passkey": { label: "管理者のパスキーをやり直し", target: "admin" },
  "tenant.create": { label: "事業者を作成", target: "tenant" },
  "tenant.invite": { label: "事業者の代表者を招待", target: "tenant" },
  "tenant.cancel_invite": { label: "事業者の招待を取り消し", target: "tenant" },
  "tenant.disable": { label: "事業者を停止", target: "tenant" },
  "tenant.enable": { label: "事業者を再開", target: "tenant" },
  "staff.invite": { label: "スタッフを招待", target: "invitation" },
  "staff.cancel_invite": { label: "スタッフの招待を取り消し", target: "invitation" },
  "staff.change_role": { label: "スタッフの役割を変更", target: "staff" },
  "staff.remove": { label: "スタッフを解除", target: "staff" },
  "member.change_email": { label: "会員のメールアドレスを変更", target: "member" },
  "member.remove_phone": { label: "会員の電話番号を外す", target: "member" },
  "member.suspend": { label: "会員の利用を停止", target: "member" },
  "member.resume": { label: "会員の利用を再開", target: "member" },
  // 会員本人の操作（対象は本人）。成功したときだけ残し、失敗したログインは残さない（匿名の計測だけ）
  "account.sign_in": { label: "ログイン", target: "member" },
  "account.sign_out": { label: "ログアウト", target: "member" },
  "account.sign_out_others": { label: "ほかの端末をログアウト", target: "member" },
  "account.change_email": { label: "メールアドレスを変更", target: "member" },
  "account.change_phone": { label: "電話番号を変更", target: "member" },
  "account.add_passkey": { label: "パスキーを追加", target: "member" },
  "account.remove_passkey": { label: "パスキーを削除", target: "member" },
  "account.link_line": { label: "LINEを追加", target: "member" },
  "account.link_google": { label: "Googleを追加", target: "member" },
  "account.unlink_line": { label: "LINEを解除", target: "member" },
  "account.unlink_google": { label: "Googleを解除", target: "member" },
  "account.delete": { label: "退会", target: "member" },
} as const satisfies Record<string, { label: string; target: TargetType }>;
export type AuditAction = keyof typeof AUDIT_ACTIONS;
/** 会員本人の操作 */
export type MemberAction = Extract<AuditAction, `account.${string}`>;

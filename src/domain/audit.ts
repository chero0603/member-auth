// 操作の記録（監査ログ）の規則（docs/rules.md「サービス管理者」の「操作の記録を残す。」）。
// 誰が（会員・管理者・スタッフの別と ID）・いつ・何を・対象の ID・端末の種類を残す。IP アドレスと連絡先は残さない

/** 操作の記録を残す日数 */
export const AUDIT_LOG_DAYS = 365;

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
} as const satisfies Record<string, { label: string; target: TargetType }>;
export type AuditAction = keyof typeof AUDIT_ACTIONS;

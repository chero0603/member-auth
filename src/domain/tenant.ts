// 事業者とスタッフの規則（docs/rules.md「事業者とスタッフ」）

/** 招待から参加までの日数 */
export const TENANT_INVITE_DAYS = 7;

/** 所属の役割と、画面での呼び名（organization プラグインの標準の役割） */
export const TENANT_ROLES = { owner: "代表者", admin: "管理者", member: "担当者" } as const;
export type TenantRole = keyof typeof TENANT_ROLES;
/** 役割の一覧（上位から） */
export const TENANT_ROLE_IDS = ["owner", "admin", "member"] as const satisfies readonly TenantRole[];

type Invitation = { status: string; expiresAt: Date };
export type InvitationState = "pending" | "expired" | "accepted" | "canceled";

/** 招待の状態。pending = 参加待ち（期限内）。期限を過ぎた参加待ちは expired */
export function invitationState(invitation: Invitation, now = Date.now()): InvitationState {
  if (invitation.status === "accepted") return "accepted";
  // 取り消し・断り（rejected）など、参加待ちでも参加済みでもないものは、取り消し済みとして扱う
  if (invitation.status !== "pending") return "canceled";
  return invitation.expiresAt.getTime() > now ? "pending" : "expired";
}

/** スタッフが事業者の画面を使えるか。所属していて、事業者が停止されていないときだけ */
export const canOpenTenant = (membership: { disabledAt: Date | null } | null) =>
  membership !== null && membership.disabledAt === null;

/**
 * スタッフ（または招待）を扱えるか。代表者はすべて、管理者は代表者以外、担当者はどれも扱えない。
 * 招待・招待の取り消し・役割の変更・解除のどれにも使う（target は相手の今の役割か、招待の役割）
 */
export const canManageStaff = (actor: TenantRole, target: TenantRole) =>
  actor === "owner" || (actor === "admin" && (target === "admin" || target === "member"));

/** 招待のときに選べる役割 */
export const invitableRoles = (actor: TenantRole) => TENANT_ROLE_IDS.filter((role) => canManageStaff(actor, role));

/**
 * 相手の役割を to に変えられるか（to が null なら解除）。扱えない相手・役割は変えられず、
 * 最後の代表者（owners は事業者の代表者の数）は、解除も、ほかの役割への変更もできない
 */
export function canChangeStaff(actor: TenantRole, target: TenantRole, to: TenantRole | null, owners: number) {
  if (!canManageStaff(actor, target) || (to !== null && (to === target || !canManageStaff(actor, to)))) return false;
  return target !== "owner" || owners > 1;
}

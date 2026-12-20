// 事業者とスタッフの規則（docs/rules.md「事業者とスタッフ」）

/** 招待から参加までの日数 */
export const TENANT_INVITE_DAYS = 7;

/** 所属の役割と、画面での呼び名（organization プラグインの標準の役割） */
export const TENANT_ROLES = { owner: "代表者", admin: "管理者", member: "担当者" } as const;
export type TenantRole = keyof typeof TENANT_ROLES;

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

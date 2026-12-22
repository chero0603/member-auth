// 会員・サービス管理者・事業者スタッフの操作の記録（auditLog。規則は src/domain/audit.ts）
import { z } from "zod";
import {
  ACTOR_TYPE_IDS,
  AUDIT_ACTIONS,
  type Actor,
  type AuditAction,
  type AuditFilter,
  MEMBER_HISTORY_SIZE,
  type MemberAction,
} from "../../domain/audit.ts";
import type { Emit } from "../../domain/log.ts";
import { all } from "./rows.ts";

const PAGE_SIZE = 50;
const actionLabels = new Map<string, string>(Object.entries(AUDIT_ACTIONS).map(([action, v]) => [action, v.label]));

/**
 * 直前の文が 1 行でも変えたときだけ記録する文。操作と同じトランザクション（batch）の、操作のすぐ後に置く。
 * target は対象の ID。ID を先に決められないときは、targetSql に target から ID を引く式を渡す。reason は管理者が入力した理由
 */
export const recordIfChanged = (
  db: D1Database,
  action: AuditAction,
  actor: Actor,
  target: string,
  now: Date,
  { targetSql = "?", reason = null }: { targetSql?: string; reason?: string | null } = {},
) =>
  db
    .prepare(
      `INSERT INTO "auditLog" ("id", "actorId", "actorType", "action", "targetType", "targetId", "device", "reason", "createdAt")
       SELECT ?, ?, ?, ?, ?, ${targetSql}, ?, ?, ? WHERE changes() > 0`,
    )
    .bind(
      crypto.randomUUID(),
      actor.id,
      actor.type,
      action,
      AUDIT_ACTIONS[action].target,
      target,
      actor.device,
      reason,
      now.toISOString(),
    );

/** 絞り込みの条件（SQL の WHERE 句と、その値） */
function where({ role, user }: AuditFilter) {
  const conditions: string[] = [];
  const values: string[] = [];
  if (role) {
    conditions.push('l."actorType" = ?');
    values.push(role);
  }
  if (user) {
    conditions.push('(l."actorId" = ? OR l."targetId" = ?)');
    values.push(user, user);
  }
  return { sql: conditions.length ? `WHERE ${conditions.join(" AND ")}` : "", values };
}

const entryRow = z.object({
  action: z.string().transform((v) => actionLabels.get(v) ?? v),
  actorType: z.enum(ACTOR_TYPE_IDS),
  actorId: z.string(),
  targetId: z.string(),
  device: z.string().nullable(),
  reason: z.string().nullable(),
  createdAt: z.string(),
  actor: z.string(),
});

const historyRow = z.object({
  action: z.string().transform((v) => actionLabels.get(v) ?? v),
  actorType: z.enum(ACTOR_TYPE_IDS),
  device: z.string().nullable(),
  createdAt: z.string(),
});

/**
 * 操作を記録する。Better Auth が行う操作（事業者のスタッフの管理）は同じトランザクションにできないので、
 * 操作が済んだあとに呼ぶ
 */
const record = async (db: D1Database, action: AuditAction, actor: Actor, target: string, now = new Date()) => {
  await db
    .prepare(
      `INSERT INTO "auditLog" ("id", "actorId", "actorType", "action", "targetType", "targetId", "device", "createdAt")
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      crypto.randomUUID(),
      actor.id,
      actor.type,
      action,
      AUDIT_ACTIONS[action].target,
      target,
      actor.device,
      now.toISOString(),
    )
    .run();
};

export const auditLogStore = (db: D1Database) => ({
  record: (action: AuditAction, actor: Actor, target: string, now?: Date) => record(db, action, actor, target, now),

  /**
   * 会員本人の操作を、本人を対象にして記録する。device は端末名。操作は済んでいるので、記録できなくても例外は出さず
   * （会員の操作の結果は変えない）、診断ログに audit.write_failed を出す
   */
  recordMember: async (action: MemberAction, userId: string, device: string, emit: Emit) => {
    try {
      await record(db, action, { type: "member", id: userId, device }, userId);
    } catch {
      emit({ event: "audit.write_failed" });
    }
  },

  /**
   * 会員のマイページに出す記録（新しい順に MEMBER_HISTORY_SIZE 件）。本人の操作と、管理者がその会員に行った操作だけで、
   * 管理者の ID と理由は返さない（画面では「運営」とだけ出す）
   */
  history: async (userId: string) =>
    all(
      db
        .prepare(
          `SELECT "action", "actorType", "device", "createdAt" FROM "auditLog"
           WHERE ("actorType" = 'member' AND "actorId" = ?1)
              OR ("actorType" = 'admin' AND "targetType" = 'member' AND "targetId" = ?1)
           ORDER BY "createdAt" DESC, "id" LIMIT ?2`,
        )
        .bind(userId, MEMBER_HISTORY_SIZE),
      historyRow,
    ),

  /**
   * 新しい順に 1 ページ分返す。page は 1 から。actor は、管理者・スタッフならメールアドレス、会員なら ID
   * （会員の連絡先は一覧に出さない）
   */
  list: async (page: number, filter: AuditFilter = {}) => {
    const condition = where(filter);
    const rows = await all(
      db
        .prepare(
          `SELECT l."action", l."actorType", l."actorId", l."targetId", l."device", l."reason", l."createdAt",
             coalesce(a."email", s."email", l."actorId") AS "actor"
           FROM "auditLog" l
           LEFT JOIN "adminUser" a ON l."actorType" = 'admin' AND a."id" = l."actorId"
           LEFT JOIN "staffUser" s ON l."actorType" = 'staff' AND s."id" = l."actorId"
           ${condition.sql}
           ORDER BY l."createdAt" DESC, l."id" LIMIT ? OFFSET ?`,
        )
        .bind(...condition.values, PAGE_SIZE + 1, (page - 1) * PAGE_SIZE),
      entryRow,
    );
    return { entries: rows.slice(0, PAGE_SIZE), hasNext: rows.length > PAGE_SIZE };
  },
});

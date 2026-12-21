// 会員・サービス管理者・事業者スタッフの操作の記録（auditLog。規則は src/domain/audit.ts）
import { z } from "zod";
import { ACTOR_TYPE_IDS, AUDIT_ACTIONS, type Actor, type AuditAction, type AuditFilter } from "../../domain/audit.ts";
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

export const auditLogStore = (db: D1Database) => ({
  /**
   * 操作を記録する。Better Auth が行う操作（事業者のスタッフの管理）は同じトランザクションにできないので、
   * 操作が済んだあとに呼ぶ
   */
  record: async (action: AuditAction, actor: Actor, target: string, now = new Date()) => {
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
  },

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

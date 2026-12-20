// サービス管理者の操作の記録（auditLog）
import { z } from "zod";
import { AUDIT_ACTIONS, type AuditAction } from "../../domain/admin.ts";
import { all } from "./rows.ts";

const PAGE_SIZE = 50;
const actionLabels = new Map<string, string>(Object.entries(AUDIT_ACTIONS));

/**
 * 直前の文が 1 行でも変えたときだけ記録する文。操作と同じトランザクション（batch）の、操作のすぐ後に置く。
 * target は対象の ID。ID を先に決められないときは、targetSql に target から ID を引く式を渡す
 */
export const recordIfChanged = (
  db: D1Database,
  action: AuditAction,
  actorId: string,
  target: string,
  now: Date,
  targetSql = "?",
) =>
  db
    .prepare(
      `INSERT INTO "auditLog" ("id", "actorId", "action", "targetId", "createdAt") SELECT ?, ?, ?, ${targetSql}, ? WHERE changes() > 0`,
    )
    .bind(crypto.randomUUID(), actorId, action, target, now.toISOString());

export const auditLogStore = (db: D1Database) => ({
  /** 新しい順に 1 ページ分返す。page は 1 から */
  list: async (page: number) => {
    const rows = await all(
      db
        .prepare(
          `SELECT l."action", l."targetId", l."createdAt", coalesce(a."email", l."actorId") AS "actor"
           FROM "auditLog" l LEFT JOIN "adminUser" a ON a."id" = l."actorId"
           ORDER BY l."createdAt" DESC, l."id" LIMIT ? OFFSET ?`,
        )
        .bind(PAGE_SIZE + 1, (page - 1) * PAGE_SIZE),
      z.object({
        action: z.string().transform((v) => actionLabels.get(v) ?? v),
        targetId: z.string(),
        createdAt: z.string(),
        actor: z.string(),
      }),
    );
    return { entries: rows.slice(0, PAGE_SIZE), hasNext: rows.length > PAGE_SIZE };
  },
});

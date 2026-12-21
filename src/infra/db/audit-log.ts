// サービス管理者と事業者スタッフの操作の記録（auditLog）。操作した人は、サービス管理者か事業者スタッフの ID
import { z } from "zod";
import { AUDIT_ACTIONS, type AuditAction } from "../../domain/admin.ts";
import { all } from "./rows.ts";

const PAGE_SIZE = 50;
const actionLabels = new Map<string, string>(Object.entries(AUDIT_ACTIONS));

/**
 * 直前の文が 1 行でも変えたときだけ記録する文。操作と同じトランザクション（batch）の、操作のすぐ後に置く。
 * target は対象の ID。ID を先に決められないときは、targetSql に target から ID を引く式を渡す。reason は管理者が入力した理由
 */
export const recordIfChanged = (
  db: D1Database,
  action: AuditAction,
  actorId: string,
  target: string,
  now: Date,
  { targetSql = "?", reason = null }: { targetSql?: string; reason?: string | null } = {},
) =>
  db
    .prepare(
      `INSERT INTO "auditLog" ("id", "actorId", "action", "targetId", "reason", "createdAt") SELECT ?, ?, ?, ${targetSql}, ?, ? WHERE changes() > 0`,
    )
    .bind(crypto.randomUUID(), actorId, action, target, reason, now.toISOString());

export const auditLogStore = (db: D1Database) => ({
  /**
   * 操作を記録する。Better Auth が行う操作（事業者のスタッフの管理）は同じトランザクションにできないので、
   * 操作が済んだあとに呼ぶ
   */
  record: async (action: AuditAction, actorId: string, target: string, now = new Date()) => {
    await db
      .prepare(`INSERT INTO "auditLog" ("id", "actorId", "action", "targetId", "createdAt") VALUES (?, ?, ?, ?, ?)`)
      .bind(crypto.randomUUID(), actorId, action, target, now.toISOString())
      .run();
  },

  /** 新しい順に 1 ページ分返す。page は 1 から */
  list: async (page: number) => {
    const rows = await all(
      db
        .prepare(
          `SELECT l."action", l."targetId", l."reason", l."createdAt", coalesce(a."email", s."email", l."actorId") AS "actor"
           FROM "auditLog" l LEFT JOIN "adminUser" a ON a."id" = l."actorId" LEFT JOIN "staffUser" s ON s."id" = l."actorId"
           ORDER BY l."createdAt" DESC, l."id" LIMIT ? OFFSET ?`,
        )
        .bind(PAGE_SIZE + 1, (page - 1) * PAGE_SIZE),
      z.object({
        action: z.string().transform((v) => actionLabels.get(v) ?? v),
        targetId: z.string(),
        reason: z.string().nullable(),
        createdAt: z.string(),
        actor: z.string(),
      }),
    );
    return { entries: rows.slice(0, PAGE_SIZE), hasNext: rows.length > PAGE_SIZE };
  },
});

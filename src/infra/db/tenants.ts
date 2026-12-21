// 事業者（organization プラグインの tenant・tenantMember・tenantInvitation）の読み書き。
// サービス管理者の操作は、操作の記録（audit-log.ts）と一緒に行う。スタッフの参加は Better Auth（src/infra/staff-auth.ts）が行う
import { z } from "zod";
import { TENANT_INVITE_DAYS, TENANT_ROLE_IDS } from "../../domain/tenant.ts";
import type { Actor } from "../../domain/audit.ts";
import { recordIfChanged } from "./audit-log.ts";
import { all, flag, one } from "./rows.ts";

const date = z
  .string()
  .nullable()
  .transform((v) => (v === null ? null : new Date(v)));
const role = z.enum(TENANT_ROLE_IDS);
const tenantRow = z.object({ id: z.string(), name: z.string(), disabledAt: date });
const membershipRow = tenantRow.extend({ role });

/** 停止されていない事業者の、期限内の参加待ちの招待（SQL の条件。i は tenantInvitation、now は今の時刻の引数） */
const usableInvitation = (now: string) => `i."status" = 'pending' AND i."expiresAt" > ${now}
  AND EXISTS (SELECT 1 FROM "tenant" t WHERE t."id" = i."organizationId" AND t."disabledAt" IS NULL)`;

/** 変える文と記録をまとめて行い、変えたかを返す */
const change = async (db: D1Database, operation: D1PreparedStatement, log: D1PreparedStatement) =>
  ((await db.batch([operation, log]))[0]?.meta.changes ?? 0) > 0;

/**
 * 代表者を招待する。同じ人への前の招待は取り消す。停止中の事業者と、すでに所属している人には何もせず false。
 * 取り消しと追加に同じ条件を付け、断るときは何も変えない
 */
async function invite(db: D1Database, tenantId: string, email: string, actor: Actor, now: Date) {
  const allowed = `EXISTS (SELECT 1 FROM "tenant" WHERE "id" = ?1 AND "disabledAt" IS NULL)
    AND NOT EXISTS (SELECT 1 FROM "tenantMember" m JOIN "staffUser" u ON u."id" = m."userId"
                    WHERE m."organizationId" = ?1 AND u."email" = ?2)`;
  const expiresAt = new Date(now.getTime() + TENANT_INVITE_DAYS * 864e5).toISOString();
  const [, invited] = await db.batch([
    db
      .prepare(
        `UPDATE "tenantInvitation" SET "status" = 'canceled'
         WHERE "organizationId" = ?1 AND "email" = ?2 AND "status" = 'pending' AND ${allowed}`,
      )
      .bind(tenantId, email),
    db
      .prepare(
        `INSERT INTO "tenantInvitation" ("id", "organizationId", "email", "role", "status", "expiresAt", "createdAt", "inviterId")
         SELECT ?3, ?1, ?2, 'owner', 'pending', ?4, ?5, NULL WHERE ${allowed}`,
      )
      .bind(tenantId, email, crypto.randomUUID(), expiresAt, now.toISOString()),
    recordIfChanged(db, "tenant.invite", actor, tenantId, now),
  ]);
  return (invited?.meta.changes ?? 0) > 0;
}

export const tenantStore = (db: D1Database) => ({
  /** 事業者の一覧（新しい順） */
  list: () =>
    all(db.prepare(`SELECT "id", "name", "disabledAt" FROM "tenant" ORDER BY "createdAt" DESC, "id"`), tenantRow),

  /** 事業者と、そのスタッフ・招待（管理画面と、事業者の画面のスタッフの管理で見る） */
  find: async (id: string) => {
    const tenant = await one(
      db.prepare(`SELECT "id", "name", "disabledAt" FROM "tenant" WHERE "id" = ?`).bind(id),
      tenantRow,
    );
    if (!tenant) return null;
    const members = await all(
      db
        .prepare(
          `SELECT m."id", m."userId", u."email", m."role" FROM "tenantMember" m JOIN "staffUser" u ON u."id" = m."userId"
           WHERE m."organizationId" = ? ORDER BY m."createdAt", m."id"`,
        )
        .bind(id),
      z.object({ id: z.string(), userId: z.string(), email: z.string(), role }),
    );
    const invitations = await all(
      db
        .prepare(
          `SELECT "id", "email", "role", "status", "expiresAt" FROM "tenantInvitation"
           WHERE "organizationId" = ? ORDER BY "createdAt" DESC, "id"`,
        )
        .bind(id),
      z.object({
        id: z.string(),
        email: z.string(),
        role,
        status: z.string(),
        expiresAt: z.string().transform((v) => new Date(v)),
      }),
    );
    return { ...tenant, members, invitations };
  },

  /** 事業者を作る。作った事業者の ID を返す */
  create: async (name: string, actor: Actor, now = new Date()) => {
    const id = crypto.randomUUID();
    await db.batch([
      // slug は organization プラグインが必須とする一意の値。画面では使わない
      db
        .prepare(`INSERT INTO "tenant" ("id", "name", "slug", "createdAt") VALUES (?1, ?2, ?1, ?3)`)
        .bind(id, name, now.toISOString()),
      recordIfChanged(db, "tenant.create", actor, id, now),
    ]);
    return id;
  },

  invite: (tenantId: string, email: string, actor: Actor, now = new Date()) => invite(db, tenantId, email, actor, now),

  /** 参加待ちの招待を取り消す */
  cancelInvite: (tenantId: string, invitationId: string, actor: Actor, now = new Date()) =>
    change(
      db,
      db
        .prepare(
          `UPDATE "tenantInvitation" SET "status" = 'canceled' WHERE "id" = ? AND "organizationId" = ? AND "status" = 'pending'`,
        )
        .bind(invitationId, tenantId),
      recordIfChanged(db, "tenant.cancel_invite", actor, tenantId, now),
    ),

  /** 事業者を停止する（disabled = true）か、再開する */
  setDisabled: (id: string, disabled: boolean, actor: Actor, now = new Date()) =>
    change(
      db,
      db
        .prepare(
          `UPDATE "tenant" SET "disabledAt" = ? WHERE "id" = ? AND "disabledAt" IS ${disabled ? "NULL" : "NOT NULL"}`,
        )
        .bind(disabled ? now.toISOString() : null, id),
      recordIfChanged(db, disabled ? "tenant.disable" : "tenant.enable", actor, id, now),
    ),
});

/** スタッフの画面から読む、所属と招待 */
export const membershipStore = (db: D1Database) => ({
  /** メールのコードでログインできるか。スタッフのアカウントがあるか、使える招待があるときだけ */
  canUseCode: async (email: string, now = new Date()) =>
    (
      await one(
        db
          .prepare(
            `SELECT EXISTS (SELECT 1 FROM "staffUser" WHERE "email" = ?1)
               OR EXISTS (SELECT 1 FROM "tenantInvitation" i WHERE i."email" = ?1 AND ${usableInvitation("?2")}) AS "ok"`,
          )
          .bind(email, now.toISOString()),
        z.object({ ok: flag }),
      )
    )?.ok === true,

  /** スタッフの所属先（停止中を含む）と、参加できる招待 */
  forStaff: async (userId: string, email: string, now = new Date()) => ({
    tenants: await all(
      db
        .prepare(
          `SELECT t."id", t."name", t."disabledAt", m."role" FROM "tenantMember" m JOIN "tenant" t ON t."id" = m."organizationId"
           WHERE m."userId" = ? ORDER BY t."name", t."id"`,
        )
        .bind(userId),
      membershipRow,
    ),
    invitations: await all(
      db
        .prepare(
          `SELECT i."id", t."name" FROM "tenantInvitation" i JOIN "tenant" t ON t."id" = i."organizationId"
           WHERE i."email" = ?1 AND ${usableInvitation("?2")} ORDER BY i."createdAt", i."id"`,
        )
        .bind(email, now.toISOString()),
      z.object({ id: z.string(), name: z.string() }),
    ),
  }),

  /** スタッフの、ある事業者への所属。所属していなければ null */
  membership: (userId: string, tenantId: string) =>
    one(
      db
        .prepare(
          `SELECT t."id", t."name", t."disabledAt", m."role" FROM "tenantMember" m JOIN "tenant" t ON t."id" = m."organizationId"
           WHERE m."userId" = ? AND m."organizationId" = ?`,
        )
        .bind(userId, tenantId),
      membershipRow,
    ),
});

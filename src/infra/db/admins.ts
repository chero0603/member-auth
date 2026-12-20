// サービス管理者（adminUser など）の読み書き。変える操作は、操作の記録（audit-log.ts）と一緒に行う
import { z } from "zod";
import { ADMIN_INVITE_DAYS } from "../../domain/admin.ts";
import { recordIfChanged } from "./audit-log.ts";
import { all, flag, one } from "./rows.ts";

const date = z
  .string()
  .nullable()
  .transform((v) => (v === null ? null : new Date(v)));
const adminRow = z.object({
  id: z.string(),
  email: z.string(),
  emailVerified: flag,
  inviteExpiresAt: date,
  disabledAt: date,
});
const ADMIN_COLUMNS = '"id", "email", "emailVerified", "inviteExpiresAt", "disabledAt"';

/**
 * まだ参加していない招待を取り消す。前に管理者だった人は、誰の操作かが分かるように、行を消さずに停止中へ戻す
 */
async function cancelInvite(db: D1Database, id: string, actorId: string, now: Date) {
  const log = recordIfChanged(db, "admin.cancel_invite", actorId, id, now);
  const results = await db.batch([
    db
      .prepare(
        `UPDATE "adminUser" SET "disabledAt" = ?1, "updatedAt" = ?1
         WHERE "id" = ?2 AND "emailVerified" = 0 AND "disabledAt" IS NULL AND "joinedBefore" = 1`,
      )
      .bind(now.toISOString(), id),
    log,
    db.prepare('DELETE FROM "adminUser" WHERE "id" = ? AND "emailVerified" = 0 AND "joinedBefore" = 0').bind(id),
    log,
  ]);
  return results.some((r) => r.meta.changes > 0);
}

/** 管理者のパスキーを引く */
const passkeyQueries = (db: D1Database) => ({
  passkeyCount: async (id: string) =>
    (
      await one(
        db.prepare('SELECT COUNT(*) AS "n" FROM "adminPasskey" WHERE "userId" = ?').bind(id),
        z.object({ n: z.number() }),
      )
    )?.n ?? 0,

  /** 有効な管理者のパスキーの ID を、認証器の ID（credentialID）から引く */
  activePasskeyId: async (userId: string, credentialId: string) =>
    (
      await one(
        db
          .prepare(
            `SELECT p."id" FROM "adminPasskey" p JOIN "adminUser" u ON u."id" = p."userId"
             WHERE p."userId" = ? AND p."credentialID" = ? AND u."emailVerified" = 1 AND u."disabledAt" IS NULL`,
          )
          .bind(userId, credentialId),
        z.object({ id: z.string() }),
      )
    )?.id ?? null,
});

export const adminStore = (db: D1Database) => {
  /** 操作と記録をまとめて行い、操作できたかを返す。after は、操作できたかによらず行う後始末 */
  const change = async (operation: D1PreparedStatement, log: D1PreparedStatement, after: D1PreparedStatement[] = []) =>
    ((await db.batch([operation, log, ...after]))[0]?.meta.changes ?? 0) > 0;

  return {
    ...passkeyQueries(db),

    findByEmail: (email: string) =>
      one(db.prepare(`SELECT ${ADMIN_COLUMNS} FROM "adminUser" WHERE "email" = ?`).bind(email), adminRow),

    list: () => all(db.prepare(`SELECT ${ADMIN_COLUMNS} FROM "adminUser" ORDER BY "createdAt", "id"`), adminRow),

    /** 招待する。期限切れ・招待中・停止中なら招待し直す。参加済みの管理者なら何もせず false */
    invite: (email: string, actorId: string, now = new Date()) =>
      change(
        db
          .prepare(
            `INSERT INTO "adminUser" ("id", "name", "email", "emailVerified", "joinedBefore", "inviteExpiresAt", "createdAt", "updatedAt")
             VALUES (?1, ?2, ?2, 0, 0, ?3, ?4, ?4)
             ON CONFLICT ("email") DO UPDATE SET "emailVerified" = 0, "disabledAt" = NULL,
               "joinedBefore" = max("joinedBefore", "disabledAt" IS NOT NULL),
               "inviteExpiresAt" = excluded."inviteExpiresAt", "updatedAt" = excluded."updatedAt"
             WHERE "emailVerified" = 0 OR "disabledAt" IS NOT NULL`,
          )
          .bind(
            crypto.randomUUID(),
            email,
            new Date(now.getTime() + ADMIN_INVITE_DAYS * 864e5).toISOString(),
            now.toISOString(),
          ),
        recordIfChanged(db, "admin.invite", actorId, email, now, '(SELECT "id" FROM "adminUser" WHERE "email" = ?)'),
        // 停止と同時に登録されたパスキーが残っていても、招待し直した人は登録からやり直す
        [
          db
            .prepare(
              'DELETE FROM "adminPasskey" WHERE "userId" IN (SELECT "id" FROM "adminUser" WHERE "email" = ? AND "emailVerified" = 0)',
            )
            .bind(email),
        ],
      ),

    /** まだ参加していない招待を取り消す */
    cancelInvite: (id: string, actorId: string, now = new Date()) => cancelInvite(db, id, actorId, now),

    /** 参加済みの管理者を停止し、ログイン中の端末とパスキーを消す。ほかに有効な管理者がいなければ何もせず false */
    disable: (id: string, actorId: string, now = new Date()) =>
      change(
        db
          .prepare(
            `UPDATE "adminUser" SET "disabledAt" = ?1, "updatedAt" = ?1
             WHERE "id" = ?2 AND "emailVerified" = 1 AND "disabledAt" IS NULL AND EXISTS (
               SELECT 1 FROM "adminUser" WHERE "id" <> ?2 AND "emailVerified" = 1 AND "disabledAt" IS NULL)`,
          )
          .bind(now.toISOString(), id),
        recordIfChanged(db, "admin.disable", actorId, id, now),
        ["adminSession", "adminPasskey"].map((table) =>
          db
            .prepare(
              `DELETE FROM "${table}" WHERE "userId" IN (SELECT "id" FROM "adminUser" WHERE "id" = ? AND "disabledAt" IS NOT NULL)`,
            )
            .bind(id),
        ),
      ),

    /** ほかの管理者のパスキーを消し、次のログインで登録し直してもらう。ログイン中の端末もログアウトする */
    resetPasskey: async (id: string, actorId: string, now = new Date()) => {
      if (id === actorId) return false;
      return change(
        db
          .prepare(
            'UPDATE "adminUser" SET "updatedAt" = ? WHERE "id" = ? AND "emailVerified" = 1 AND "disabledAt" IS NULL',
          )
          .bind(now.toISOString(), id),
        recordIfChanged(db, "admin.reset_passkey", actorId, id, now),
        ["adminSession", "adminPasskey"].map((table) =>
          db.prepare(`DELETE FROM "${table}" WHERE "userId" = ?`).bind(id),
        ),
      );
    },
  };
};

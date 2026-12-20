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

export const adminStore = (db: D1Database) => {
  const findByEmail = (email: string) =>
    one(db.prepare(`SELECT ${ADMIN_COLUMNS} FROM "adminUser" WHERE "email" = ?`).bind(email), adminRow);

  /** 操作と記録をまとめて行い、操作できたかを返す。after は、操作できたかによらず行う後始末 */
  const change = async (operation: D1PreparedStatement, log: D1PreparedStatement, after: D1PreparedStatement[] = []) =>
    ((await db.batch([operation, log, ...after]))[0]?.meta.changes ?? 0) > 0;

  return {
    findByEmail,

    list: () => all(db.prepare(`SELECT ${ADMIN_COLUMNS} FROM "adminUser" ORDER BY "createdAt", "id"`), adminRow),

    passkeyCount: async (id: string) =>
      (
        await one(
          db.prepare('SELECT COUNT(*) AS "n" FROM "adminPasskey" WHERE "userId" = ?').bind(id),
          z.object({ n: z.number() }),
        )
      )?.n ?? 0,

    /** 招待する。期限切れ・招待中・停止中なら招待し直す。参加済みの管理者なら何もせず false */
    invite: async (email: string, actorId: string, now = new Date()) => {
      const at = now.toISOString();
      const expires = new Date(now.getTime() + ADMIN_INVITE_DAYS * 864e5).toISOString();
      const existing = await findByEmail(email);
      const id = existing?.id ?? crypto.randomUUID();
      const operation = existing
        ? db
            .prepare(
              'UPDATE "adminUser" SET "emailVerified" = 0, "disabledAt" = NULL, "inviteExpiresAt" = ?, "updatedAt" = ? WHERE "id" = ? AND ("emailVerified" = 0 OR "disabledAt" IS NOT NULL)',
            )
            .bind(expires, at, id)
        : db
            .prepare(
              'INSERT INTO "adminUser" ("id", "name", "email", "emailVerified", "inviteExpiresAt", "createdAt", "updatedAt") VALUES (?, ?, ?, 0, ?, ?, ?)',
            )
            .bind(id, email, email, expires, at, at);
      return change(operation, recordIfChanged(db, "admin.invite", actorId, id, now));
    },

    /** まだ参加していない招待を取り消す */
    cancelInvite: (id: string, actorId: string, now = new Date()) =>
      change(
        db.prepare('DELETE FROM "adminUser" WHERE "id" = ? AND "emailVerified" = 0').bind(id),
        recordIfChanged(db, "admin.cancel_invite", actorId, id, now),
      ),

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
        db.prepare('DELETE FROM "adminPasskey" WHERE "userId" = ?').bind(id),
        recordIfChanged(db, "admin.reset_passkey", actorId, id, now),
        [db.prepare('DELETE FROM "adminSession" WHERE "userId" = ?').bind(id)],
      );
    },
  };
};

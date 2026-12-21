// サービス管理者（adminUser など）の読み書き。変える操作は、操作の記録（audit-log.ts）と一緒に行う
import { z } from "zod";
import { ADMIN_INVITE_DAYS } from "../../domain/admin.ts";
import type { Actor } from "../../domain/audit.ts";
import { recordIfChanged } from "./audit-log.ts";
import { all, flag, one } from "./rows.ts";

const date = z
  .string()
  .nullable()
  .transform((v) => (v === null ? null : new Date(v)));
const idRow = z.object({ id: z.string() });
const adminRow = z.object({
  id: z.string(),
  email: z.string(),
  registered: flag,
  inviteExpiresAt: date,
  disabledAt: date,
});
/** パスキーを登録済みか（SQL の式） */
const REGISTERED = 'EXISTS (SELECT 1 FROM "adminPasskey" WHERE "userId" = "adminUser"."id")';
const ADMIN_COLUMNS = `"id", "email", ${REGISTERED} AS "registered", "inviteExpiresAt", "disabledAt"`;
const registerBy = (now: Date) => new Date(now.getTime() + ADMIN_INVITE_DAYS * 864e5).toISOString();

/** 管理者の行のあるテーブルから消す文。where は、対象の管理者を選ぶ条件（? に values が入る） */
const removeWhere = (db: D1Database, table: "adminSession" | "adminPasskey", where: string, ...values: string[]) =>
  db.prepare(`DELETE FROM "${table}" WHERE "userId" IN (SELECT "id" FROM "adminUser" WHERE ${where})`).bind(...values);

/** 招待する。停止中の人に、停止と重なった登録のパスキーが残っていれば、登録からやり直せるように先に消す */
async function invite(db: D1Database, email: string, actor: Actor, now: Date) {
  const [, invited] = await db.batch([
    removeWhere(db, "adminPasskey", '"email" = ? AND "disabledAt" IS NOT NULL', email),
    db
      .prepare(
        `INSERT INTO "adminUser" ("id", "name", "email", "emailVerified", "joinedBefore", "inviteExpiresAt", "createdAt", "updatedAt")
             VALUES (?1, ?2, ?2, 0, 0, ?3, ?4, ?4)
             ON CONFLICT ("email") DO UPDATE SET "disabledAt" = NULL,
               "joinedBefore" = max("joinedBefore", "disabledAt" IS NOT NULL),
               "inviteExpiresAt" = excluded."inviteExpiresAt", "updatedAt" = excluded."updatedAt"
             WHERE "disabledAt" IS NOT NULL OR NOT ${REGISTERED}`,
      )
      .bind(crypto.randomUUID(), email, registerBy(now), now.toISOString()),
    recordIfChanged(db, "admin.invite", actor, email, now, {
      targetSql: '(SELECT "id" FROM "adminUser" WHERE "email" = ?)',
    }),
  ]);
  return (invited?.meta.changes ?? 0) > 0;
}

/**
 * パスキーを登録する前の招待を取り消す。前に管理者だった人は、誰の操作かが分かるように、行を消さずに停止中へ戻す
 */
async function cancelInvite(db: D1Database, id: string, actor: Actor, now: Date) {
  const log = recordIfChanged(db, "admin.cancel_invite", actor, id, now);
  const [disabled, , deleted] = await db.batch([
    db
      .prepare(
        `UPDATE "adminUser" SET "disabledAt" = ?1, "updatedAt" = ?1
         WHERE "id" = ?2 AND "disabledAt" IS NULL AND "joinedBefore" = 1 AND NOT ${REGISTERED}`,
      )
      .bind(now.toISOString(), id),
    log,
    db.prepare(`DELETE FROM "adminUser" WHERE "id" = ? AND "joinedBefore" = 0 AND NOT ${REGISTERED}`).bind(id),
    log,
    removeWhere(db, "adminSession", '"id" = ? AND "disabledAt" IS NOT NULL', id),
  ]);
  return [disabled, deleted].some((r) => (r?.meta.changes ?? 0) > 0);
}

/** 管理者のパスキーの読み書き */
const passkeyStore = (db: D1Database) => ({
  hasPasskey: async (userId: string) =>
    (await one(db.prepare('SELECT "id" FROM "adminPasskey" WHERE "userId" = ?').bind(userId), idRow)) !== null,

  /** 停止していない管理者のパスキーの ID を、認証器の ID（credentialID）から引く */
  activePasskeyId: async (userId: string, credentialId: string) =>
    (
      await one(
        db
          .prepare(
            `SELECT p."id" FROM "adminPasskey" p JOIN "adminUser" u ON u."id" = p."userId"
             WHERE p."userId" = ? AND p."credentialID" = ? AND u."disabledAt" IS NULL`,
          )
          .bind(userId, credentialId),
        idRow,
      )
    )?.id ?? null,

  /** 登録に使ったログインがもう無ければ、登録したパスキーを消す。消したら true */
  dropPasskeyUnlessSignedIn: async (passkeyId: string, sessionToken: string) =>
    (
      await db
        .prepare(
          'DELETE FROM "adminPasskey" WHERE "id" = ? AND NOT EXISTS (SELECT 1 FROM "adminSession" WHERE "token" = ?)',
        )
        .bind(passkeyId, sessionToken)
        .run()
    ).meta.changes > 0,
});

export const adminStore = (db: D1Database) => {
  /** 操作と記録をまとめて行い、操作できたかを返す。after は、操作できたかによらず行う後始末 */
  const change = async (operation: D1PreparedStatement, log: D1PreparedStatement, after: D1PreparedStatement[] = []) =>
    ((await db.batch([operation, log, ...after]))[0]?.meta.changes ?? 0) > 0;

  return {
    ...passkeyStore(db),

    findByEmail: (email: string) =>
      one(db.prepare(`SELECT ${ADMIN_COLUMNS} FROM "adminUser" WHERE "email" = ?`).bind(email), adminRow),

    list: () => all(db.prepare(`SELECT ${ADMIN_COLUMNS} FROM "adminUser" ORDER BY "createdAt", "id"`), adminRow),

    /** 招待する。登録待ち・期限切れ・停止中なら招待し直す。パスキーを登録済みの管理者なら何もせず false */
    invite: (email: string, actor: Actor, now = new Date()) => invite(db, email, actor, now),

    /** パスキーを登録する前の招待を取り消す */
    cancelInvite: (id: string, actor: Actor, now = new Date()) => cancelInvite(db, id, actor, now),

    /** 管理者を停止し、ログイン中の端末とパスキーを消す。ほかに有効な管理者がいなければ何もせず false */
    disable: (id: string, actor: Actor, now = new Date()) =>
      change(
        db
          .prepare(
            `UPDATE "adminUser" SET "disabledAt" = ?1, "updatedAt" = ?1
             WHERE "id" = ?2 AND "disabledAt" IS NULL AND ${REGISTERED} AND EXISTS (
               SELECT 1 FROM "adminPasskey" p JOIN "adminUser" u ON u."id" = p."userId"
               WHERE u."id" <> ?2 AND u."disabledAt" IS NULL)`,
          )
          .bind(now.toISOString(), id),
        recordIfChanged(db, "admin.disable", actor, id, now),
        (["adminSession", "adminPasskey"] as const).map((table) =>
          removeWhere(db, table, '"id" = ? AND "disabledAt" IS NOT NULL', id),
        ),
      ),

    /**
     * ほかの管理者のパスキーを消してログアウトし、期限内に登録し直してもらう。パスキーが無ければ何もせず false。
     * 同時に互いのものを消して、有効な管理者がいなくならないよう、操作した人のパスキーが今もあることを確かめる
     */
    resetPasskey: async (id: string, actor: Actor, now = new Date()) => {
      if (id === actor.id) return false;
      // 断るときは何も消さないように、どの文にも同じ条件を付ける。条件に使うパスキーは最後に消す
      const target = `"id" = ?1 AND "disabledAt" IS NULL AND ${REGISTERED}
        AND EXISTS (SELECT 1 FROM "adminPasskey" WHERE "userId" = ?2)`;
      return change(
        db
          .prepare(
            `UPDATE "adminUser" SET "inviteExpiresAt" = ?3, "joinedBefore" = 1, "updatedAt" = ?4 WHERE ${target}`,
          )
          .bind(id, actor.id, registerBy(now), now.toISOString()),
        recordIfChanged(db, "admin.reset_passkey", actor, id, now),
        (["adminSession", "adminPasskey"] as const).map((table) => removeWhere(db, table, target, id, actor.id)),
      );
    },
  };
};

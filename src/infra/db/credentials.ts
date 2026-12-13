// パスキーとログイン中のセッション（Better Auth の passkey・session テーブル）を、マイページと本人確認のために読む
import { z } from "zod";
import { all, flag, one } from "./rows.ts";

export const passkeyStore = (db: D1Database) => ({
  list: (userId: string) =>
    all(
      db
        .prepare('SELECT "id", "name", "createdAt", "backedUp" FROM "passkey" WHERE "userId" = ? ORDER BY "createdAt"')
        .bind(userId),
      z.object({ id: z.string(), name: z.string().nullable(), createdAt: z.string().nullable(), backedUp: flag }),
    ),

  count: async (userId: string) =>
    (
      await one(
        db.prepare('SELECT COUNT(*) AS "n" FROM "passkey" WHERE "userId" = ?').bind(userId),
        z.object({ n: z.number() }),
      )
    )?.n ?? 0,

  /** その会員のパスキー。無ければ null */
  find: (id: string, userId: string) =>
    one(
      db.prepare('SELECT "name" FROM "passkey" WHERE "id" = ? AND "userId" = ?').bind(id, userId),
      z.object({ name: z.string().nullable() }),
    ),
});

export const sessionStore = (db: D1Database) => ({
  /** 有効なセッション（最後に使った順）。Better Auth の list-sessions はログイン直後しか使えないため、D1 を直接読む */
  listActive: (userId: string, now: Date) =>
    all(
      db
        .prepare(
          'SELECT "id", "userAgent", "updatedAt" FROM "session" WHERE "userId" = ? AND "expiresAt" > ? ORDER BY "updatedAt" DESC',
        )
        .bind(userId, now.toISOString()),
      z.object({ id: z.string(), userAgent: z.string().nullable(), updatedAt: z.string() }),
    ),

  remove: async (id: string, userId: string) => {
    await db.prepare('DELETE FROM "session" WHERE "id" = ? AND "userId" = ?').bind(id, userId).run();
  },

  /** トークンで指したセッションを消す（作ったが、画面には渡さないログイン状態） */
  removeByToken: async (token: string) => {
    await db.prepare('DELETE FROM "session" WHERE "token" = ?').bind(token).run();
  },
});

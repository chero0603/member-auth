// 新規登録の途中の情報（README「会員は、必須の情報がそろって確かめられた時点で作る」）。Better Auth の verification テーブルに
// 期限つきで置き、期限の過ぎたものは毎日の掃除（cleanup.ts）が消す。識別子は Cookie の値のハッシュで、値そのものは置かない
import { z } from "zod";
import { one } from "./rows.ts";

const identifier = (tokenHash: string) => `signup:${tokenHash}`;
const row = z.object({ value: z.string(), expiresAt: z.string() });

export const signUpStore = (db: D1Database) => ({
  /** 本人を確かめたメールアドレスを、登録の途中の情報として置く */
  start: async (tokenHash: string, email: string, now: Date, expiresAt: Date) => {
    await db
      .prepare(
        'INSERT INTO "verification" ("id", "identifier", "value", "expiresAt", "createdAt", "updatedAt") VALUES (?, ?, ?, ?, ?, ?)',
      )
      .bind(
        crypto.randomUUID(),
        identifier(tokenHash),
        email,
        expiresAt.toISOString(),
        now.toISOString(),
        now.toISOString(),
      )
      .run();
  },

  /** 登録の途中の情報（期限が過ぎていても返す）。無ければ null */
  find: async (tokenHash: string) => {
    const found = await one(
      db.prepare('SELECT "value", "expiresAt" FROM "verification" WHERE "identifier" = ?').bind(identifier(tokenHash)),
      row,
    );
    return found ? { email: found.value, expiresAt: new Date(found.expiresAt) } : null;
  },

  remove: async (tokenHash: string) => {
    await db.prepare('DELETE FROM "verification" WHERE "identifier" = ?').bind(identifier(tokenHash)).run();
  },
});

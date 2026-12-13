// 新規登録の途中の情報（docs/rules.md「会員は、必須の情報がそろって確かめられた時点で作る」）。Better Auth の verification テーブルに
// 期限つきで置き、期限の過ぎたものは毎日の掃除（cleanup.ts）が消す。識別子は Cookie の値のハッシュで、値そのものは置かない
import { z } from "zod";
import { type SignUpData, signUpDataSchema } from "../../domain/signup.ts";
import { one } from "./rows.ts";

const identifier = (tokenHash: string) => `signup:${tokenHash}`;
const row = z.object({ value: z.string(), expiresAt: z.string() });

/** 置いた JSON を読む。形が違えば（壊れた行など）null */
function parseData(value: string): SignUpData | null {
  try {
    const parsed = signUpDataSchema.safeParse(JSON.parse(value));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export const signUpStore = (db: D1Database) => ({
  /** 本人を確かめた情報を、登録の途中の情報として置く */
  start: async (tokenHash: string, data: SignUpData, now: Date, expiresAt: Date) => {
    await db
      .prepare(
        'INSERT INTO "verification" ("id", "identifier", "value", "expiresAt", "createdAt", "updatedAt") VALUES (?, ?, ?, ?, ?, ?)',
      )
      .bind(
        crypto.randomUUID(),
        identifier(tokenHash),
        JSON.stringify(data),
        expiresAt.toISOString(),
        now.toISOString(),
        now.toISOString(),
      )
      .run();
  },

  /** 登録の途中の情報（期限が過ぎていても返す）。無いか、読めなければ null */
  find: async (tokenHash: string) => {
    const found = await one(
      db.prepare('SELECT "value", "expiresAt" FROM "verification" WHERE "identifier" = ?').bind(identifier(tokenHash)),
      row,
    );
    const data = found ? parseData(found.value) : null;
    return found && data ? { data, expiresAt: new Date(found.expiresAt) } : null;
  },

  /** 登録の途中の情報を書き換える（期限はそのまま） */
  save: async (tokenHash: string, data: SignUpData, now: Date) => {
    await db
      .prepare('UPDATE "verification" SET "value" = ?, "updatedAt" = ? WHERE "identifier" = ?')
      .bind(JSON.stringify(data), now.toISOString(), identifier(tokenHash))
      .run();
  },

  remove: async (tokenHash: string) => {
    await db.prepare('DELETE FROM "verification" WHERE "identifier" = ?').bind(identifier(tokenHash)).run();
  },
});

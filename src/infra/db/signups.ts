// 新規登録の途中の情報（docs/rules.md「会員は、必須の情報がそろって確かめられた時点で作る」）。Better Auth の verification テーブルに
// 期限つきで置き、期限の過ぎたものは毎日の掃除（cleanup.ts）が消す。識別子は Cookie の値のハッシュで、値そのものは置かない
import { z } from "zod";
import { type SignUpData, signUpDataSchema } from "../../domain/signup.ts";
import { one } from "./rows.ts";

const identifier = (tokenHash: string) => `signup:${tokenHash}`;
/** 登録を完了する処理が受け取ったもの。「登録をやめる」や、ほかの画面からの完了は、もう受け付けない */
const claimed = (tokenHash: string) => `signup-claimed:${tokenHash}`;
const row = z.object({ value: z.string(), expiresAt: z.string() });

/** 取り合いの結果。done は取れた、busy はほかの処理が先に受け取っている、gone は無い（取り消し・完了・期限切れ） */
type Taken = "done" | "busy" | "gone";

/** 置いた JSON を読む。形が違えば（壊れた行など）null */
function parseData(value: string): SignUpData | null {
  try {
    const parsed = signUpDataSchema.safeParse(JSON.parse(value));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/** 途中の情報を取る文（UPDATE か DELETE）を流し、取れたかを返す。取れなかった理由も、割り込まれないよう一緒に調べる */
async function take(db: D1Database, tokenHash: string, statement: D1PreparedStatement): Promise<Taken> {
  const [taken, busy] = await db.batch([
    statement,
    db.prepare('SELECT 1 FROM "verification" WHERE "identifier" = ?').bind(claimed(tokenHash)),
  ]);
  if (taken?.meta.changes) return "done";
  return busy?.results.length ? "busy" : "gone";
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

  /** 登録を完了する前に受け取る。受け取れるのは 1 回だけで、その後の cancel は効かない。期限が過ぎていれば受け取れない */
  claim: (tokenHash: string, now: Date) =>
    take(
      db,
      tokenHash,
      db
        .prepare('UPDATE "verification" SET "identifier" = ? WHERE "identifier" = ? AND "expiresAt" > ?')
        .bind(claimed(tokenHash), identifier(tokenHash), now.toISOString()),
    ),

  /** 受け取った途中の情報を、入力し直せるよう data にして戻す（期限はそのまま） */
  release: async (tokenHash: string, data: SignUpData, now: Date) => {
    await db
      .prepare('UPDATE "verification" SET "identifier" = ?, "value" = ?, "updatedAt" = ? WHERE "identifier" = ?')
      .bind(identifier(tokenHash), JSON.stringify(data), now.toISOString(), claimed(tokenHash))
      .run();
  },

  /** 受け取った途中の情報を消す（登録の完了） */
  finish: async (tokenHash: string) => {
    await db.prepare('DELETE FROM "verification" WHERE "identifier" = ?').bind(claimed(tokenHash)).run();
  },

  /** 途中の情報を消す（取り消し・期限切れ）。登録を完了する処理が先に受け取っていれば、消さずに busy */
  cancel: (tokenHash: string) =>
    take(db, tokenHash, db.prepare('DELETE FROM "verification" WHERE "identifier" = ?').bind(identifier(tokenHash))),
});

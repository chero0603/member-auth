// サービス管理者が扱う会員（Better Auth の user テーブル）: 検索と、お問い合わせを受けての連絡先の修正（docs/rules.md）
import { z } from "zod";
import type { Mail } from "../../domain/mail.ts";
import type { Actor } from "../../domain/audit.ts";
import { recordIfChanged } from "./audit-log.ts";
import { enqueueIfChanged } from "./mail-outbox.ts";
import { all, flag, one } from "./rows.ts";

const SEARCH_LIMIT = 20;
const member = z.object({
  id: z.string(),
  email: z.string(),
  emailVerified: flag,
  phoneNumber: z.string().nullable(),
  familyName: z.string().nullable(),
  givenName: z.string().nullable(),
  createdAt: z.string().transform((v) => new Date(v)),
  suspended: flag,
});
const COLUMNS = `"id", "email", "emailVerified", "phoneNumber", "familyName", "givenName", "createdAt", coalesce("banned", 0) AS "suspended"`;

export const memberStore = (db: D1Database) => ({
  /**
   * メールアドレス（大文字・小文字は区別しない）・電話番号・会員の ID の、どれかの完全一致で探す。
   * phone は、入力を電話番号として整えたもの（電話番号の形でなければ null）
   */
  search: (query: string, phone: string | null) =>
    all(
      db
        .prepare(
          `SELECT ${COLUMNS} FROM "user" WHERE lower("email") = ? OR "phoneNumber" = ? OR "id" = ? ORDER BY "createdAt" LIMIT ?`,
        )
        .bind(query.toLowerCase(), phone, query, SEARCH_LIMIT),
      member,
    ),

  find: (id: string) => one(db.prepare(`SELECT ${COLUMNS} FROM "user" WHERE "id" = ?`).bind(id), member),

  /**
   * メールアドレスを書き換え（確認済みにする）、通知を送信待ちに入れ、操作の記録を残し、ログイン中の端末をすべてログアウトする。
   * ほかの会員が使っているアドレスや今と同じアドレスなら、何もせず false を返す。すべて同じトランザクションで、
   * 通知・記録・ログアウトは、前の文が行を変えたときだけ行う（どれかが失敗すれば、書き換えも行わない）
   */
  changeEmail: async (id: string, email: string, actor: Actor, reason: string, mails: Mail[], now = new Date()) => {
    const [changed] = await db.batch([
      db
        .prepare(
          `UPDATE "user" SET "email" = ?, "emailVerified" = 1, "updatedAt" = ?
           WHERE "id" = ? AND lower("email") != ? AND NOT EXISTS (SELECT 1 FROM "user" WHERE lower("email") = ? AND "id" != ?)`,
        )
        .bind(email, now.toISOString(), id, email, email, id),
      ...mails.map((mail) => enqueueIfChanged(db, mail, now)),
      recordIfChanged(db, "member.change_email", actor, id, now, { reason }),
      db.prepare('DELETE FROM "session" WHERE "userId" = ? AND changes() > 0').bind(id),
    ]);
    return (changed?.meta.changes ?? 0) > 0;
  },

  /** 電話番号を外し、通知（あれば）を送信待ちに入れ、操作の記録を残す。番号が無ければ何もせず false を返す */
  removePhone: async (id: string, actor: Actor, reason: string, mail: Mail | null, now = new Date()) => {
    const [changed] = await db.batch([
      db
        .prepare('UPDATE "user" SET "phoneNumber" = NULL, "updatedAt" = ? WHERE "id" = ? AND "phoneNumber" IS NOT NULL')
        .bind(now.toISOString(), id),
      ...(mail ? [enqueueIfChanged(db, mail, now)] : []),
      recordIfChanged(db, "member.remove_phone", actor, id, now, { reason }),
    ]);
    return (changed?.meta.changes ?? 0) > 0;
  },

  /**
   * 利用を停止・再開する（Better Auth の admin プラグインの banned。停止中は、ログインの状態を作る直前で止まる）。
   * 通知（あれば）を送信待ちに入れ、操作の記録を残し、停止のときはログイン中の端末をすべてログアウトする。
   * すでにその状態なら何もせず false を返す。すべて同じトランザクションで、前の文が行を変えたときだけ続ける
   */
  setSuspended: async (
    id: string,
    suspended: boolean,
    actor: Actor,
    reason: string,
    mail: Mail | null,
    now = new Date(),
  ) => {
    const [changed] = await db.batch([
      db
        .prepare('UPDATE "user" SET "banned" = ?, "updatedAt" = ? WHERE "id" = ? AND coalesce("banned", 0) != ?')
        .bind(Number(suspended), now.toISOString(), id, Number(suspended)),
      ...(mail ? [enqueueIfChanged(db, mail, now)] : []),
      recordIfChanged(db, suspended ? "member.suspend" : "member.resume", actor, id, now, { reason }),
      ...(suspended ? [db.prepare('DELETE FROM "session" WHERE "userId" = ? AND changes() > 0').bind(id)] : []),
    ]);
    return (changed?.meta.changes ?? 0) > 0;
  },
});

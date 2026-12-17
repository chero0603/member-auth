// 会員（Better Auth の user・account テーブル）のうち、Better Auth の API では扱えない読み書き
import { z } from "zod";
import { isPlaceholderEmail } from "../../domain/email.ts";
import { one } from "./rows.ts";

const notificationEmail = (db: D1Database) => async (userId: string) => {
  const parsed = z
    .object({ email: z.string(), emailVerified: z.union([z.boolean(), z.number()]) })
    .safeParse(await db.prepare('SELECT "email", "emailVerified" FROM "user" WHERE "id" = ?').bind(userId).first());
  if (!parsed.success) return null;
  const { email, emailVerified } = parsed.data;
  return (emailVerified === true || emailVerified === 1) && !isPlaceholderEmail(email) ? email : null;
};

export const userStore = (db: D1Database) => ({
  notificationEmail: notificationEmail(db),
  saveUsername: async (userId: string, username: string | null) => {
    await db
      .prepare('UPDATE "user" SET "username" = ?, "updatedAt" = ? WHERE "id" = ?')
      .bind(username, new Date().toISOString(), userId)
      .run();
  },
  /**
   * アイコンの画像のキーを入れ替え（null なら外し）、前のキーと公開名を返す。会員がもういない（変換のあいだに
   * 退会したなど）ときは null を返す。前のキーを読むのと入れ替えを 1 つのバッチ（D1 のトランザクション）で行うので、
   * 同時に登録しても、前の画像を消し損ねない
   */
  swapIcon: async (
    userId: string,
    key: string | null,
    username?: string | null,
  ): Promise<{ previous: string | null; previousName: string | null } | null> => {
    const [before] = await db.batch([
      db.prepare('SELECT "iconKey","username" FROM "user" WHERE "id" = ?').bind(userId),
      username === undefined
        ? db
            .prepare('UPDATE "user" SET "iconKey" = ?, "updatedAt" = ? WHERE "id" = ?')
            .bind(key, new Date().toISOString(), userId)
        : db
            .prepare('UPDATE "user" SET "iconKey" = ?, "username" = ?, "updatedAt" = ? WHERE "id" = ?')
            .bind(key, username, new Date().toISOString(), userId),
    ]);
    const [row] = z
      .array(z.object({ iconKey: z.string().nullable(), username: z.string().nullable() }))
      .parse(before?.results ?? []);
    return row ? { previous: row.iconKey, previousName: row.username } : null;
  },
  /** 削除時に画像を消せなかった場合だけ戻す。他の変更が先なら上書きしない。 */
  undoRemoval: async (userId: string, key: string, previous: string | null, submitted: string | null) => {
    await db
      .prepare(
        'UPDATE "user" SET "iconKey" = ?, "username" = ?, "updatedAt" = ? WHERE "id" = ? AND "iconKey" IS NULL AND "username" IS ?',
      )
      .bind(key, previous, new Date().toISOString(), userId, submitted)
      .run();
  },
  /** その電話番号を、ほかの会員が登録しているか。userId を省くと（新規登録で、まだ会員がいない）すべての会員から探す */
  phoneTaken: async (phone: string, userId?: string) =>
    (await db
      .prepare('SELECT 1 AS "ok" FROM "user" WHERE "phoneNumber" = ? AND "id" != ?')
      // 会員の id は空にならないので、省いたときは誰も除かない
      .bind(phone, userId ?? "")
      .first()) !== null,

  /** そのメールアドレスを、ほかの会員が使っているか。userId を省くと（新規登録で、まだ会員がいない）すべての会員から探す */
  emailTaken: async (email: string, userId?: string) =>
    (await db
      .prepare('SELECT 1 AS "ok" FROM "user" WHERE lower("email") = ? AND "id" != ?')
      // 会員の id は空にならないので、省いたときは誰も除かない
      .bind(email, userId ?? "")
      .first()) !== null,

  saveCustomer: saveCustomer(db),
  saveName: async (userId: string, familyName: string, givenName: string) => {
    await db
      .prepare('UPDATE "user" SET "familyName" = ?, "givenName" = ?, "name" = ?, "updatedAt" = ? WHERE "id" = ?')
      .bind(familyName, givenName, `${familyName} ${givenName}`, new Date().toISOString(), userId)
      .run();
  },

  /** お名前の読み（全角カタカナ） */
  saveKana: async (userId: string, familyNameKana: string, givenNameKana: string) => {
    await db
      .prepare('UPDATE "user" SET "familyNameKana" = ?, "givenNameKana" = ?, "updatedAt" = ? WHERE "id" = ?')
      .bind(familyNameKana, givenNameKana, new Date().toISOString(), userId)
      .run();
  },

  /**
   * 電話番号を登録する。ほかの会員が登録している番号なら登録せず false を返す。
   * 確かめと登録を 1 つの文で行うので、同時に同じ番号を送っても 2 人には登録されない（一意の索引も止める）
   */
  savePhone: async (userId: string, phone: string, now: Date) => {
    const r = await db
      .prepare(
        'UPDATE "user" SET "phoneNumber" = ?, "updatedAt" = ? WHERE "id" = ? AND NOT EXISTS (SELECT 1 FROM "user" WHERE "phoneNumber" = ? AND "id" != ?)',
      )
      .bind(phone, now.toISOString(), userId, phone, userId)
      .run();
    return r.meta.changes > 0;
  },

  /** Google でログインしたときに保存した ID トークン */
  googleIdToken: async (userId: string) =>
    (
      await one(
        db
          .prepare('SELECT "idToken" FROM "account" WHERE "userId" = ? AND "providerId" = ? AND "idToken" IS NOT NULL')
          .bind(userId, "google"),
        z.object({ idToken: z.string() }),
      )
    )?.idToken ?? null,
});

type CustomerValues = {
  familyName: string;
  givenName: string;
  familyNameKana: string;
  givenNameKana: string;
  phone: string;
};
/** 保存リクエスト中に別の更新が入った場合も、氏名と電話番号を上書きしない。 */
const saveCustomer =
  (db: D1Database) => async (userId: string, previous: CustomerValues, values: CustomerValues, now: Date) => {
    const { familyName, givenName, familyNameKana, givenNameKana, phone } = values;
    const result = await db
      .prepare(`UPDATE "user" SET "familyName"=?, "givenName"=?, "name"=?, "familyNameKana"=?, "givenNameKana"=?, "phoneNumber"=?, "updatedAt"=?
      WHERE "id"=? AND "phoneNumber"=? AND "familyName"=? AND "givenName"=? AND "familyNameKana"=? AND "givenNameKana"=?
      AND NOT EXISTS (SELECT 1 FROM "user" WHERE "phoneNumber"=? AND "id"!=?)`)
      .bind(
        familyName,
        givenName,
        `${familyName} ${givenName}`,
        familyNameKana,
        givenNameKana,
        phone,
        now.toISOString(),
        userId,
        previous.phone,
        previous.familyName,
        previous.givenName,
        previous.familyNameKana,
        previous.givenNameKana,
        phone,
        userId,
      )
      .run();
    return result.meta.changes > 0;
  };

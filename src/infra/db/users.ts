// 会員（Better Auth の user・account テーブル）のうち、Better Auth の API では扱えない読み書き
import { z } from "zod";
import type { PhoneOwner } from "../../domain/member.ts";
import { flag, one } from "./rows.ts";

const phoneOwnerRow = z.object({ id: z.string(), email: z.string(), emailVerified: flag });

export const userStore = (db: D1Database) => ({
  /** その電話番号を確認済みで登録している会員 */
  phoneOwner: (phone: string): Promise<PhoneOwner | null> =>
    one(
      db
        .prepare(
          'SELECT "id", "email", "emailVerified" FROM "user" WHERE "phoneNumber" = ? AND "phoneNumberVerified" = 1',
        )
        .bind(phone),
      phoneOwnerRow,
    ),

  /** その電話番号を登録している、ほかの会員（確認済みかどうかを問わない） */
  otherPhoneOwner: (phone: string, userId: string): Promise<PhoneOwner | null> =>
    one(
      db
        .prepare('SELECT "id", "email", "emailVerified" FROM "user" WHERE "phoneNumber" = ? AND "id" != ?')
        .bind(phone, userId),
      phoneOwnerRow,
    ),

  /** そのメールアドレスを、ほかの会員が使っているか */
  emailTaken: async (email: string, userId: string) =>
    (await db
      .prepare('SELECT 1 AS "ok" FROM "user" WHERE lower("email") = ? AND "id" != ?')
      .bind(email, userId)
      .first()) !== null,

  saveName: async (userId: string, familyName: string, givenName: string) => {
    await db
      .prepare('UPDATE "user" SET "familyName" = ?, "givenName" = ?, "name" = ?, "updatedAt" = ? WHERE "id" = ?')
      .bind(familyName, givenName, `${familyName} ${givenName}`, new Date().toISOString(), userId)
      .run();
  },

  /** 電話番号を確認済みとして登録し、ほかの会員に登録されていれば外す */
  assignPhone: async (userId: string, phone: string, now: Date) => {
    await db.batch([
      db
        .prepare(
          'UPDATE "user" SET "phoneNumber" = NULL, "phoneNumberVerified" = 0, "updatedAt" = ? WHERE "phoneNumber" = ? AND "id" != ?',
        )
        .bind(now.toISOString(), phone, userId),
      db
        .prepare('UPDATE "user" SET "phoneNumber" = ?, "phoneNumberVerified" = 1, "updatedAt" = ? WHERE "id" = ?')
        .bind(phone, now.toISOString(), userId),
    ]);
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

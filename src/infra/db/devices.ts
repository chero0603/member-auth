// ログインに使った端末（knownDevice テーブル）。新しい端末からのログインの判定と通知に使う
import { z } from "zod";
import { all, one } from "./rows.ts";

export const deviceStore = (db: D1Database) => ({
  /** その会員がこの端末で以前ログインしたことがあれば、その記録の id */
  find: async (userId: string, deviceIdHash: string) =>
    (
      await one(
        db
          .prepare('SELECT "id" FROM "knownDevice" WHERE "userId" = ? AND "deviceIdHash" = ?')
          .bind(userId, deviceIdHash),
        z.object({ id: z.string() }),
      )
    )?.id ?? null,

  touch: async (id: string, label: string, now: Date) => {
    await db
      .prepare('UPDATE "knownDevice" SET "lastSeenAt" = ?, "label" = ? WHERE "id" = ?')
      .bind(now.toISOString(), label, id)
      .run();
  },

  count: async (userId: string) =>
    (
      await one(
        db.prepare('SELECT COUNT(*) AS "n" FROM "knownDevice" WHERE "userId" = ?').bind(userId),
        z.object({ n: z.number() }),
      )
    )?.n ?? 0,

  /** notified なら、新しい端末として扱った（通知した）記録にする */
  add: async (userId: string, deviceIdHash: string, label: string, now: Date, notified: boolean) => {
    await db
      .prepare(
        'INSERT INTO "knownDevice" ("id", "userId", "deviceIdHash", "label", "firstSeenAt", "lastSeenAt", "notifiedAt") VALUES (?, ?, ?, ?, ?, ?, ?)',
      )
      .bind(
        crypto.randomUUID(),
        userId,
        deviceIdHash,
        label,
        now.toISOString(),
        now.toISOString(),
        notified ? now.toISOString() : null,
      )
      .run();
  },

  /** since より後に新しい端末として扱った記録（新しい順に 5 件。今の端末を除く） */
  recentNew: (userId: string, since: Date, currentHash: string) =>
    all(
      db
        .prepare(
          'SELECT "label", "notifiedAt" FROM "knownDevice" WHERE "userId" = ? AND "notifiedAt" > ? AND "deviceIdHash" != ? ORDER BY "notifiedAt" DESC LIMIT 5',
        )
        .bind(userId, since.toISOString(), currentHash),
      z.object({ label: z.string(), notifiedAt: z.string() }),
    ),
});

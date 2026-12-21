import { z } from "zod";
import type { Mail } from "../../domain/mail.ts";
import { all } from "./rows.ts";

const rowSchema = z.object({
  id: z.string(),
  to: z.string(),
  subject: z.string(),
  text: z.string(),
  attempts: z.number(),
});

/** 直前の文が行を変えたときだけ、メールを送信待ちに入れる文。操作と同じトランザクション（batch）の、操作のすぐ後に置く */
export const enqueueIfChanged = (db: D1Database, mail: Mail, now: Date) =>
  db
    .prepare(
      'INSERT INTO "mailOutbox" ("id", "to", "subject", "text", "attempts", "state", "nextAttemptAt") SELECT ?, ?, ?, ?, 0, ?, ? WHERE changes() > 0',
    )
    .bind(crypto.randomUUID(), mail.to, mail.subject, mail.text, "ready", now.toISOString());

export const mailOutboxStore = (db: D1Database) => ({
  enqueue: async (mail: Mail, now: Date, state: "ready" | "prepared" = "ready") => {
    const id = crypto.randomUUID();
    await db
      .prepare(
        'INSERT INTO "mailOutbox" ("id", "to", "subject", "text", "attempts", "state", "nextAttemptAt") VALUES (?, ?, ?, ?, 0, ?, ?)',
      )
      .bind(id, mail.to, mail.subject, mail.text, state, now.toISOString())
      .run();
    return id;
  },

  activate: async (id: string, now: Date) => {
    await db
      .prepare('UPDATE "mailOutbox" SET "state" = ?, "nextAttemptAt" = ? WHERE "id" = ? AND "state" = ?')
      .bind("ready", now.toISOString(), id, "prepared")
      .run();
  },

  claimDue: (now: Date, lockedUntil: Date, limit: number) =>
    all(
      db
        .prepare(
          `UPDATE "mailOutbox"
          SET "attempts" = "attempts" + 1, "lockedUntil" = ?
          WHERE "id" IN (
            SELECT "id" FROM "mailOutbox"
            WHERE "state" = ? AND "nextAttemptAt" <= ? AND ("lockedUntil" IS NULL OR "lockedUntil" < ?)
            ORDER BY "nextAttemptAt", "id" LIMIT ?
          )
          RETURNING "id", "to", "subject", "text", "attempts"`,
        )
        .bind(lockedUntil.toISOString(), "ready", now.toISOString(), now.toISOString(), limit),
      rowSchema,
    ),

  markSent: async (id: string, lockedUntil: Date) => {
    await db
      .prepare('DELETE FROM "mailOutbox" WHERE "id" = ? AND "lockedUntil" = ?')
      .bind(id, lockedUntil.toISOString())
      .run();
  },

  retry: async (id: string, lockedUntil: Date, nextAttemptAt: Date) => {
    await db
      .prepare('UPDATE "mailOutbox" SET "nextAttemptAt" = ?, "lockedUntil" = NULL WHERE "id" = ? AND "lockedUntil" = ?')
      .bind(nextAttemptAt.toISOString(), id, lockedUntil.toISOString())
      .run();
  },
});

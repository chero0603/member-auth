// D1 の throttle テーブルを使った回数制限の記録（判定は src/domain/throttle.ts）
import { z } from "zod";
import { afterSend, judge, type Limit, type Verdict } from "../../domain/throttle.ts";
import { one } from "./rows.ts";

const throttleRow = z.object({ count: z.number(), windowStart: z.number(), lastAt: z.number() });

export function throttleStore(db: D1Database) {
  const read = (key: string) =>
    one(db.prepare('SELECT "count", "windowStart", "lastAt" FROM "throttle" WHERE "key" = ?').bind(key), throttleRow);

  const check = async (key: string, limit: Limit, now = Date.now()): Promise<Verdict> =>
    judge(await read(key), limit, now);

  async function record(key: string, limit: Limit, now = Date.now()): Promise<void> {
    const next = afterSend(await read(key), limit, now);
    await db
      .prepare(
        'INSERT INTO "throttle" ("id", "key", "count", "windowStart", "lastAt") VALUES (?, ?, ?, ?, ?) ' +
          'ON CONFLICT("key") DO UPDATE SET "count" = excluded."count", "windowStart" = excluded."windowStart", "lastAt" = excluded."lastAt"',
      )
      .bind(crypto.randomUUID(), key, next.count, next.windowStart, now)
      .run();
  }

  return {
    check,
    record,
    /** 次に送れるまでの秒数（今すぐ送れるなら 0）。画面の再送ボタンに出す */
    async waitSec(key: string, limit: Limit, now = Date.now()): Promise<number> {
      const v = await check(key, limit, now);
      return v.ok ? 0 : v.retryAfterSec;
    },
    /** 制限内なら記録して ok を返す */
    async hit(key: string, limit: Limit): Promise<Verdict> {
      const v = await check(key, limit);
      if (v.ok) await record(key, limit);
      return v;
    },
  };
}

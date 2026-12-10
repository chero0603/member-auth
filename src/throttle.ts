// D1 の throttle テーブルを使った簡単な回数制限
export type Limit = { windowSec: number; max: number; minGapSec?: number };
export type Verdict = { ok: true } | { ok: false; reason: "gap" | "max"; retryAfterSec: number };

type Row = { count: number; windowStart: number; lastAt: number };

export async function check(db: D1Database, key: string, limit: Limit, now = Date.now()): Promise<Verdict> {
  const row = await db
    .prepare('SELECT "count", "windowStart", "lastAt" FROM "throttle" WHERE "key" = ?')
    .bind(key)
    .first<Row>();
  if (!row || now - row.windowStart >= limit.windowSec * 1000) return { ok: true };
  if (limit.minGapSec && now - row.lastAt < limit.minGapSec * 1000) {
    return { ok: false, reason: "gap", retryAfterSec: Math.ceil((row.lastAt + limit.minGapSec * 1000 - now) / 1000) };
  }
  if (row.count >= limit.max) {
    return { ok: false, reason: "max", retryAfterSec: Math.ceil((row.windowStart + limit.windowSec * 1000 - now) / 1000) };
  }
  return { ok: true };
}

export async function record(db: D1Database, key: string, limit: Limit, now = Date.now()): Promise<void> {
  const row = await db
    .prepare('SELECT "count", "windowStart" FROM "throttle" WHERE "key" = ?')
    .bind(key)
    .first<Row>();
  const fresh = !row || now - row.windowStart >= limit.windowSec * 1000;
  await db
    .prepare(
      'INSERT INTO "throttle" ("id", "key", "count", "windowStart", "lastAt") VALUES (?, ?, ?, ?, ?) ' +
        'ON CONFLICT("key") DO UPDATE SET "count" = excluded."count", "windowStart" = excluded."windowStart", "lastAt" = excluded."lastAt"',
    )
    .bind(crypto.randomUUID(), key, fresh ? 1 : row!.count + 1, fresh ? now : row!.windowStart, now)
    .run();
}

/** 制限内なら記録して ok を返す */
export async function hit(db: D1Database, key: string, limit: Limit): Promise<Verdict> {
  const v = await check(db, key, limit);
  if (v.ok) await record(db, key, limit);
  return v;
}

export async function sha256(text: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// D1 の throttle テーブルを使った簡単な回数制限
//
// minGapSec に配列を渡すと、送るたびに間隔が延びる（例 [30, 60, 120]: 1回目の再送は30秒後、
// 2回目は60秒後、3回目以降は120秒後）。ふつうの再送は待たせず、連打だけを抑える。
export type Limit = { windowSec: number; max: number; minGapSec?: number | number[] };
export type Verdict = { ok: true } | { ok: false; reason: "gap" | "max"; retryAfterSec: number };

type Row = { count: number; windowStart: number; lastAt: number };

/** その回数まで送ったあとに空ける間隔（秒） */
function gapAfter(limit: Limit, count: number): number {
  const g = limit.minGapSec;
  if (!g) return 0;
  if (typeof g === "number") return g;
  return g[Math.min(Math.max(count, 1), g.length) - 1] ?? 0;
}

const readRow = (db: D1Database, key: string) =>
  db.prepare('SELECT "count", "windowStart", "lastAt" FROM "throttle" WHERE "key" = ?').bind(key).first<Row>();

function judge(row: Row | null, limit: Limit, now: number): Verdict {
  if (!row || now - row.windowStart >= limit.windowSec * 1000) return { ok: true };
  if (row.count >= limit.max) {
    return {
      ok: false,
      reason: "max",
      retryAfterSec: Math.ceil((row.windowStart + limit.windowSec * 1000 - now) / 1000),
    };
  }
  const gap = gapAfter(limit, row.count) * 1000;
  if (gap && now - row.lastAt < gap) {
    return { ok: false, reason: "gap", retryAfterSec: Math.ceil((row.lastAt + gap - now) / 1000) };
  }
  return { ok: true };
}

export async function check(db: D1Database, key: string, limit: Limit, now = Date.now()): Promise<Verdict> {
  return judge(await readRow(db, key), limit, now);
}

/** 次に送れるまでの秒数（今すぐ送れるなら 0）。画面の再送ボタンに出す */
export async function waitSec(db: D1Database, key: string, limit: Limit, now = Date.now()): Promise<number> {
  const v = judge(await readRow(db, key), limit, now);
  return v.ok ? 0 : v.retryAfterSec;
}

export async function record(db: D1Database, key: string, limit: Limit, now = Date.now()): Promise<void> {
  const row = await db.prepare('SELECT "count", "windowStart" FROM "throttle" WHERE "key" = ?').bind(key).first<Row>();
  // 窓が切れていれば数え直す
  const next =
    !row || now - row.windowStart >= limit.windowSec * 1000
      ? { count: 1, windowStart: now }
      : { count: row.count + 1, windowStart: row.windowStart };
  await db
    .prepare(
      'INSERT INTO "throttle" ("id", "key", "count", "windowStart", "lastAt") VALUES (?, ?, ?, ?, ?) ' +
        'ON CONFLICT("key") DO UPDATE SET "count" = excluded."count", "windowStart" = excluded."windowStart", "lastAt" = excluded."lastAt"',
    )
    .bind(crypto.randomUUID(), key, next.count, next.windowStart, now)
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

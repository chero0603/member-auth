/** 1日1回の掃除（wrangler.jsonc の triggers.crons）。期限切れの記録を消す */
export async function cleanup(db: D1Database) {
  const now = Date.now();
  const iso = (ms: number) => new Date(ms).toISOString();
  const results = await db.batch([
    db.prepare('DELETE FROM "session" WHERE "expiresAt" < ?').bind(iso(now)),
    db.prepare('DELETE FROM "verification" WHERE "expiresAt" < ?').bind(iso(now)),
    db.prepare('DELETE FROM "throttle" WHERE "lastAt" < ?').bind(now - 2 * 864e5),
    db.prepare('DELETE FROM "rateLimit" WHERE "lastRequest" < ?').bind(now - 864e5),
    // 端末の Cookie の有効期限（400日）を過ぎた記録
    db.prepare('DELETE FROM "knownDevice" WHERE "lastSeenAt" < ?').bind(iso(now - 400 * 864e5)),
  ]);
  console.log(
    "cleanup",
    results.map((r) => r.meta.changes),
  );
}

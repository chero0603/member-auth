// 回数制限の判定（記録は src/infra/db/throttle.ts。記録するときの判定は、同じ規則を SQL で行う）
//
// minGapSec に配列を渡すと、送るたびに間隔が延びる（例 [30, 60, 120]: 1回目の再送は30秒後、
// 2回目は60秒後、3回目以降は120秒後）。ふつうの再送は待たせず、連打だけを抑える。
export type Limit = { windowSec: number; max: number; minGapSec?: number | number[] };
export type Verdict = { ok: true } | { ok: false; reason: "gap" | "max"; retryAfterSec: number };

/** そのキーのこれまでの記録 */
export type ThrottleRow = { count: number; windowStart: number; lastAt: number };

/** その回数まで送ったあとに空ける間隔（秒） */
function gapAfter(limit: Limit, count: number): number {
  const g = limit.minGapSec;
  if (!g) return 0;
  if (typeof g === "number") return g;
  return g[Math.min(Math.max(count, 1), g.length) - 1] ?? 0;
}

const windowExpired = (row: ThrottleRow, limit: Limit, now: number) => now - row.windowStart >= limit.windowSec * 1000;

export function judge(row: ThrottleRow | null, limit: Limit, now: number): Verdict {
  if (!row || windowExpired(row, limit, now)) return { ok: true };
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

/**
 * いくつかの制限をまとめて判定する。どれかにかかれば、理由（上限か間隔か）は並べた順で最初にかかった制限のもの、
 * あと何秒かは、かかった制限がすべて外れるまで（例 1 時間の上限は 11:00、1 日の上限は明日 09:00 に外れるなら、
 * 明日 09:00 まで。早いほうを案内すると、その時刻に押してもまた断られる）
 */
export function judgeAll(verdicts: Verdict[]): Verdict {
  const denied = verdicts.flatMap((v) => (v.ok ? [] : [v]));
  const [first] = denied;
  if (!first) return { ok: true };
  return { ...first, retryAfterSec: Math.max(...denied.map((v) => v.retryAfterSec)) };
}

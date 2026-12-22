// 開発環境の数字（kit/metrics.mjs）の計算。GitHub とリポジトリから読んだ値を受け取るだけで、何も読み書きしない
import { isRecord } from "./config.ts";

/** 中央値（数が偶数なら真ん中の 2 つの平均）。値が無ければ null */
export function median(values: number[]): number | null {
  // 写してから並べる（渡された配列の順を変えない）
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const upper = sorted[mid];
  if (upper === undefined) return null;
  const lower = sorted[mid - 1];
  return sorted.length % 2 === 0 && lower !== undefined ? (lower + upper) / 2 : upper;
}

/** 割合（0〜1）。分母が 0 なら null */
export function ratio(part: number, whole: number): number | null {
  return whole === 0 ? null : part / whole;
}

/** 審査のコメントの見出し（/pr-merge が書く形。合格のときは kit/review-adapter.ts も同じ形を求める） */
const ROUND = /^## 審査の結果（([1-9]\d*) 回目）$/;

/** PR のコメントの本文から、2 回目以上の審査に入ったか。見るのは、各コメントの 1 行目（見出し）だけ */
export function secondReview(comments: string[]): boolean {
  return comments.some((body) => Number(ROUND.exec(body.split(/\r?\n/, 1)[0] ?? "")?.[1]) >= 2);
}

const isList = (v: unknown): v is unknown[] => Array.isArray(v);
const count = (v: unknown) => (isList(v) ? v.length : 0);

/** Claude Code の設定（.claude/settings.json）の、permissions の規則の数（種類ごと）と、フックのコマンドの数（イベントをまたいだ合計） */
export function settingsCounts(settings: unknown): { allow: number; ask: number; deny: number; hooks: number } {
  const root = isRecord(settings) ? settings : {};
  const permissions = isRecord(root["permissions"]) ? root["permissions"] : {};
  const events = isRecord(root["hooks"]) ? Object.values(root["hooks"]) : [];
  const hooks = events
    .flatMap((groups) => (isList(groups) ? groups : []))
    .reduce((sum: number, group) => sum + count(isRecord(group) ? group["hooks"] : undefined), 0);
  return {
    allow: count(permissions["allow"]),
    ask: count(permissions["ask"]),
    deny: count(permissions["deny"]),
    hooks,
  };
}

/** 秒の単位の所要時間（「1 分 5 秒」「45 秒」「2 分」） */
function elapsed(ms: number): string {
  const total = Math.round(ms / 1000);
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  if (!minutes) return `${seconds} 秒`;
  return seconds ? `${minutes} 分 ${seconds} 秒` : `${minutes} 分`;
}

/** GitHub の記録の始まりと終わり（startedAt・completedAt）から、かかった時間。どちらかが無ければ null */
function span(item: Record<string, unknown>): number | null {
  const started = item["startedAt"];
  const completed = item["completedAt"];
  if (typeof started !== "string" || typeof completed !== "string") return null;
  const ms = Date.parse(completed) - Date.parse(started);
  return Number.isNaN(ms) ? null : ms;
}

/**
 * 既定ブランチの CI の、名前が job のジョブの所要時間と、工程（ステップ）ごとの所要時間の中央値の行。runs は実行ごとの jobs
 * （`gh run view <id> --json jobs` の jobs）で、数えるのは成功したジョブと、飛ばしていない工程だけ。工程は最初に出てきた順に並べる。
 * ジョブの中央値が target（ミリ秒）を超えたら、超えた時間と、長い工程を長い順に 3 つまで添える
 */
export function ciStepLines(runs: unknown[], job: string, target: number): string[] {
  const totals: number[] = [];
  const steps = new Map<string, number[]>();
  for (const jobs of runs) {
    const found = isList(jobs) ? jobs.find((j) => isRecord(j) && j["name"] === job) : undefined;
    if (!isRecord(found) || found["conclusion"] !== "success") continue;
    const total = span(found);
    if (total === null) continue;
    totals.push(total);
    for (const s of isList(found["steps"]) ? found["steps"] : []) {
      if (!isRecord(s) || s["conclusion"] === "skipped" || typeof s["name"] !== "string") continue;
      const ms = span(s);
      if (ms !== null) steps.set(s["name"], [...(steps.get(s["name"]) ?? []), ms]);
    }
  }
  const total = median(totals);
  const head = `- 既定ブランチの CI の ${job} ジョブの所要時間`;
  if (total === null) return [`${head}: —（成功した実行が無い）`];
  const each = [...steps].map(([name, values]) => ({ name, ms: median(values) ?? 0 }));
  // 写してから並べる（工程の順の each を変えない）
  const longest = [...each]
    .sort((a, b) => b.ms - a.ms)
    .slice(0, 3)
    .map((s) => `${s.name} ${elapsed(s.ms)}`);
  const verdict =
    total > target
      ? `目標 ${elapsed(target)}を ${elapsed(total - target)}超えた。長いのは ${longest.join("・")}`
      : `目標 ${elapsed(target)}以内`;
  return [
    `${head}（直近の成功 ${totals.length} 回の中央値）: ${elapsed(total)}（${verdict}）`,
    ...each.map((s) => `  - ${s.name}: ${elapsed(s.ms)}`),
  ];
}

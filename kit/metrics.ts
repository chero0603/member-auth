// 開発環境の数字（kit/metrics.mjs）の計算。GitHub とリポジトリから読んだ値を受け取るだけで、何も読み書きしない
import { isRecord, type KitConfig } from "./config.ts";
import { ALLOWED_FILE, type AllowedMutant, checkSurvivors, wholeRanges } from "./mutation.ts";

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

/** 審査のコメントの見出しの語と、何回目か（/pr-merge は「## 審査の結果（<回> 回目）」と書く。以前の書き方も数える） */
const REVIEW = /審査|レビュー|review/i;
const ROUND = /(\d+)\s*回目/g;

/** PR のコメントの本文から、2 回目以上の審査に入ったか。見るのは、各コメントの 1 行目（見出し）だけ */
export function secondReview(comments: string[]): boolean {
  return comments.some((body) => {
    const heading = body.split("\n", 1)[0] ?? "";
    return REVIEW.test(heading) && [...heading.matchAll(ROUND)].some((m) => Number(m[1]) >= 2);
  });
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

/** 対象の全体に変異を当てた結果の行（下の mutationLines が出す形）。振り返りの記録にこの行があれば、全体を数えた（kit/review-due.ts） */
export const MUTATION_LINE = /^- 対象の全体（\d+ ファイル）で生き残った変異: \d+（/m;

/**
 * 対象の全体で生き残った変異のうち、残してよいものの記録（allowed）に無いものの数（と、多いファイル 3 つまで）と、どの生き残りにも
 * 当たらない古い記録の行。コマンドの引数 args に --mutation が無いか、kit.config.json に
 * mutation が無ければ、変異を当てず、行も無い。tracked に対象のファイルが無ければ、変異を当てず、古い記録の行だけ。read はファイルの中身を、run は範囲に変異を
 * 当てた出力（生き残りを 1 行に 1 つ）を、seconds は経過した秒数を返す
 */
export function mutationLines(
  args: string[],
  mutation: KitConfig["mutation"],
  allowed: AllowedMutant[],
  tracked: string[],
  read: (file: string) => string,
  run: (mutation: NonNullable<KitConfig["mutation"]>, ranges: string[]) => string,
  seconds: () => number,
): string[] {
  if (!args.includes("--mutation") || !mutation) return [];
  const ranges = wholeRanges(tracked, mutation, read);
  const old = (entries: AllowedMutant[]) =>
    entries.map((m) => `- もう当たらない記録（${ALLOWED_FILE} から消す）: ${m.file} の「${m.code}」の ${m.change}`);
  if (!ranges.length) return old(allowed);
  const started = seconds();
  const { left, kept, stale } = checkSurvivors(run(mutation, ranges), allowed, read);
  const minutes = Math.round((seconds() - started) / 60);
  const files = left.map((line) => line.split(":")[0]);
  const top = [...new Set(files)]
    .map((file) => ({ file, count: files.filter((f) => f === file).length }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 3)
    .map(({ file, count }) => `${file} ${count}`);
  const most = top.length ? `多いのは ${top.join("・")}。` : "";
  return [
    `- 対象の全体（${ranges.length} ファイル）で生き残った変異: ${left.length}（${most}ほかに、理由を記録して残したもの ${kept}。${minutes} 分）`,
    ...old(stale),
  ];
}

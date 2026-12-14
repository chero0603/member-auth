// 開発環境の数字（kit/metrics.mjs）の計算。GitHub とリポジトリから読んだ値を受け取るだけで、何も読み書きしない
import { isRecord, type KitConfig } from "./config.ts";
import { wholeRanges } from "./mutation.ts";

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

/**
 * 対象の全体で生き残った変異の数の行。kit.config.json に mutation が無いか、files に対象のファイルが無ければ、変異を当てず、
 * 行も無い。read はファイルの中身を、run は範囲に変異を当てた出力（生き残りを 1 行に 1 つ）を、seconds は経過した秒数を返す
 */
export function mutationLines(
  mutation: KitConfig["mutation"],
  files: string[],
  read: (file: string) => string,
  run: (mutation: NonNullable<KitConfig["mutation"]>, ranges: string[]) => string,
  seconds: () => number,
): string[] {
  const ranges = mutation ? wholeRanges(files, mutation, read) : [];
  if (!mutation || !ranges.length) return [];
  const started = seconds();
  const left = run(mutation, ranges)
    .split("\n")
    .filter((line) => line.trim()).length;
  const minutes = Math.round((seconds() - started) / 60);
  return [`- 対象の全体（${ranges.length} ファイル）で生き残った変異: ${left}（${minutes} 分）`];
}

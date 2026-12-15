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
 * 当てた出力（生き残りを 1 行に 1 つ）を、seconds は経過した秒数を返す。行（lines）に添えて、記録に無い生き残り（left）も返す
 */
export function mutationLines(
  args: string[],
  mutation: KitConfig["mutation"],
  allowed: AllowedMutant[],
  tracked: string[],
  read: (file: string) => string,
  run: (mutation: NonNullable<KitConfig["mutation"]>, ranges: string[]) => string,
  seconds: () => number,
): { lines: string[]; left: string[] } {
  if (!args.includes("--mutation") || !mutation) return { lines: [], left: [] };
  const ranges = wholeRanges(tracked, mutation, read);
  const old = (entries: AllowedMutant[]) =>
    entries.map((m) => `- もう当たらない記録（${ALLOWED_FILE} から消す）: ${m.file} の「${m.code}」の ${m.change}`);
  if (!ranges.length) return { lines: old(allowed), left: [] };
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
  return {
    lines: [
      `- 対象の全体（${ranges.length} ファイル）で生き残った変異: ${left.length}（${most}ほかに、理由を記録して残したもの ${kept}。${minutes} 分）`,
      ...old(stale),
    ],
    left,
  };
}

/** 全体の計測で見つけた見逃しの Issue の題名。開いている Issue を探すのにも使う */
const SURVIVORS_TITLE = "全体の計測で見つけた、テストが見逃す変更を片づける";
/** Issue に並べる見逃しの数と、1 件の文字数の上限（GitHub の本文の上限 65,536 字に収まるように） */
const MAX_LISTED = 200;
const MAX_LINE = 250;

/** 見逃しの Issue の本文と、すでに開いている Issue に足すコメント */
function survivorsReport(left: string[]): { body: string; comment: string } {
  const rest = left.length - MAX_LISTED;
  const list = [
    `理由を記録していない見逃し ${left.length} 件:`,
    "",
    "````",
    ...left.slice(0, MAX_LISTED).map((line) => line.slice(0, MAX_LINE)),
    ...(rest > 0 ? [`ほか ${rest} 件（node kit/metrics.mjs --mutation で出し直す）`] : []),
    "````",
  ];
  const body = [
    "### 背景",
    "",
    "対象の全体に変異を当てたところ（`node kit/metrics.mjs --mutation`）、テストが気づかない変更があった。人に聞かずに自動で起票した。着手するかは人が決める。",
    "",
    ...list,
    "",
    "### 完了条件",
    "",
    `- [ ] 上の 1 件ずつについて、テストを足すか、振る舞いが変わらない理由を \`${ALLOWED_FILE}\` に記録する`,
    "  - 確かめ: `node kit/metrics.mjs --mutation` で、生き残った変異が 0",
    "- [ ] 本物の不具合が見つかったら、この Issue では直さず起票する",
    "",
    "### 範囲外",
    "",
    "- 変異の対象を広げること",
    "",
    "### 確認方法",
    "",
    "- 上の計測の出力",
  ];
  return { body: body.join("\n"), comment: ["全体の計測で、また見つかった。", "", ...list].join("\n") };
}

/**
 * 見逃し（left）があれば、人に聞かずに Issue を作って Backlog に置くか、同じ題名の開いている Issue にコメントで足し、出力に添える行を
 * 返す。無ければ、何も呼ばずに null。run はコマンドを実行して標準出力を返す（input は標準入力に渡す。失敗は例外）。Issue を
 * 作った後に Backlog に置けなければ、作った Issue の URL を添えた例外にする
 */
export function fileSurvivors(
  left: string[],
  run: (command: string, args: string[], input?: string) => string,
): string | null {
  if (!left.length) return null;
  const open: unknown = JSON.parse(
    run("gh", ["issue", "list", "--state", "open", "--limit", "1000", "--json", "number,title"]),
  );
  const same = (i: unknown) => isRecord(i) && i["title"] === SURVIVORS_TITLE;
  const issue: unknown = Array.isArray(open) ? open.find(same) : undefined;
  const { body, comment } = survivorsReport(left);
  if (isRecord(issue)) {
    run("gh", ["issue", "comment", String(issue["number"]), "--body-file", "-"], comment);
    return `- 見逃しを、開いている Issue に足した: #${String(issue["number"])}`;
  }
  const url = run(
    "gh",
    ["issue", "create", "--type", "Task", "--title", SURVIVORS_TITLE, "--body-file", "-"],
    body,
  ).trim();
  const number = url.slice(url.lastIndexOf("/") + 1);
  try {
    run("node", ["kit/project-status.mjs", number, "Backlog"]);
  } catch (e) {
    // 作った Issue を伝える（やり直すと、同じ題名の Issue にコメントするだけになり、Backlog に置かれないため）
    const reason = e instanceof Error ? e.message : String(e);
    throw new Error(
      `${url} は作ったが、Backlog に置けなかった（node kit/project-status.mjs ${number} Backlog で置く）: ${reason}`,
    );
  }
  return `- 見逃しの Issue を作って Backlog に置いた: ${url}`;
}

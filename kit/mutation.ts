// PR の審査の前に、変えた行だけに変異を当てる（ミューテーションテスト）ときの判定（kit/review-input.mjs が使う）と、
// 生き残った変異（テストが見逃した変更）の合否（kit/review-record.mjs が使う）。
// 対象（kit.config.json の mutation）のファイルを選び、git diff の出力から変えた行の範囲を出す。対象の全体に当てるとき
// の範囲も出す

/**
 * 変異を当てているあいだの目印（git の管理場所に置く、kit/run-mutation.mjs を使うプロセスの番号を書いたファイル）。そのあいだの
 * 作業ツリーは変異を埋め込んだ中身なので、Stop フック（.claude/hooks/stop-check.mjs）は、このプロセスが動いていれば検査しない
 */
export const MUTATION_MARKER = "kit-mutation.pid";

/** 対象のファイル。paths（/ で終わるものはディレクトリ）にあり、extensions のどれかで終わるもの */
export type Target = { paths: string[]; extensions: string[] };

export const isTarget = (file: string, { paths, extensions }: Target) =>
  extensions.some((e) => file.endsWith(e)) && paths.some((p) => (p.endsWith("/") ? file.startsWith(p) : file === p));

/** 区切りの行（@@ -<前の行>[,<数>] +<後の行>[,<数>] @@）の、前の行の数と、後の始めの行と行の数 */
const HUNK = /^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

/**
 * 変えた行の範囲（「ファイル:始めの行-終わりの行」。行は変えた後のもの）。diff は git diff --unified=0 --no-prefix（前後の
 * 行と、パスの a/・b/ を付けない）の出力。対象のファイルの、足した・書き換えた行だけを返し、消しただけのところと、消した
 * ファイル（+++ /dev/null）は返さない。空なら、対象のファイルを変えていない（変異を当てない）
 */
export function mutationRanges(diff: string, target: Target): string[] {
  const ranges: string[] = [];
  let file: string | null = null;
  // 読んでいる区切りの、まだ読んでいない - と + の行の数（変えた行の中身を、見出しの行と取り違えないため）
  let left = 0;
  for (const line of diff.split("\n")) {
    if (left > 0) {
      if (line.startsWith("-") || line.startsWith("+")) left--;
      continue;
    }
    if (line.startsWith("+++ ")) {
      const path = line.slice("+++ ".length);
      file = isTarget(path, target) ? path : null;
      continue;
    }
    const m = HUNK.exec(line);
    if (!m) continue;
    const before = m[1] === undefined ? 1 : Number(m[1]);
    const start = Number(m[2]);
    const count = m[3] === undefined ? 1 : Number(m[3]);
    left = before + count;
    if (file && count > 0) ranges.push(`${file}:${start}-${start + count - 1}`);
  }
  return ranges;
}

/** files のうち対象のファイルの、始めから終わりまでの範囲（mutationRanges と同じ形）。read はファイルの中身を返す */
export const wholeRanges = (files: string[], target: Target, read: (file: string) => string) =>
  files.filter((file) => isTarget(file, target)).map((file) => `${file}:1-${read(file).split("\n").length}`);

/** 変異を確かめた結果のファイルの名前（git の管理場所の agent-review/ に置く） */
export const mutantsFile = (pr: string) => `pr-${pr}-mutants.txt`;

/**
 * 変異を確かめた結果のファイルの中身。1 行目は確かめたコミット、後ろは生き残った変異（output の空でない行。言語ごとの
 * コマンドが 1 行に 1 つ出す）に、番号を付けたもの。番号はコミットと変異の中身から決める（hash は 16 進の文字列を返す）ので、
 * 許容する理由を、ほかのコミットや、実行し直したときの別の変異には使えない
 */
export const mutantsText = (head: string, output: string, hash: (text: string) => string) =>
  [
    `確かめたコミット: ${head}`,
    ...output
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => `M-${hash(`${head} ${line}`).slice(0, 8)} ${line}`),
    "",
  ].join("\n");

/** 結果のファイルの中身にある、生き残った変異の行 */
export const survivors = (text: string) => text.split("\n").filter((line) => line.startsWith("M-"));

/**
 * 審査の合格を記録してはいけない理由。記録してよければ null。text は結果のファイルの中身（無ければ null）。head の変異を
 * 確かめていないか、生き残った変異のうち、許容する理由の行（「許容 M-<番号>: <理由>」。箇条書きでもよい）が comments
 * （PR のコメント）に無いものがあれば止める
 */
export function mutationBlocker(text: string | null, head: string, comments: string[]): string | null {
  if (text?.split("\n")[0] !== `確かめたコミット: ${head}`) {
    return "今のコミットの変異を確かめていません。node kit/review-input.mjs から審査をやり直してください";
  }
  const excused = new Set(
    comments.flatMap((c) => [...c.matchAll(/^[-*\s]*許容 (M-[0-9a-f]{8}): *\S/gm)].map((m) => m[1])),
  );
  const left = survivors(text).filter((line) => !excused.has(line.split(" ")[0]));
  if (!left.length) return null;
  return `生き残った変異があります。テストを足すか、レビュアーが書いた「許容 M-<番号>: <理由>」の行を審査の結果のコメントに入れてください\n${left.join("\n")}`;
}

// PR の審査の前に、変えた行だけに変異を当てる（ミューテーションテスト）ときの判定（kit/review-input.mjs が使う）。
// 対象（kit.config.json の mutation）のファイルを選び、git diff の出力から変えた行の範囲を出す

/**
 * 変異を当てているあいだの目印（git の管理場所に置く、kit/review-input.mjs のプロセスの番号を書いたファイル）。そのあいだの
 * 作業ツリーは変異を埋め込んだ中身なので、Stop フック（.claude/hooks/stop-check.mjs）は、このプロセスが動いていれば検査しない
 */
export const MUTATION_MARKER = "kit-mutation.pid";

/** 対象のファイル。paths（/ で終わるものはディレクトリ）にあり、extensions のどれかで終わるもの */
type Target = { paths: string[]; extensions: string[] };

const isTarget = (file: string, { paths, extensions }: Target) =>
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

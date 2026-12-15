// PR の審査の前に、変えた行だけに変異を当てる（ミューテーションテスト）ときの判定（kit/review-input.mjs が使う）と、
// 生き残った変異（テストが見逃した変更）を、残してよいものの記録（kit.mutants.json）と突き合わせる判定と、その合否
// （kit/review-record.mjs が使う）。
// 対象（kit.config.json の mutation）のファイルを選び、git diff の出力から変えた行の範囲を出す。対象の全体に当てるとき
// の範囲も出す
import { isRecord } from "./config.ts";

/**
 * 変異を当てているあいだの目印（git の管理場所に置く、kit/run-mutation.mjs を使うプロセスの番号を書いたファイル）。そのあいだの
 * 作業ツリーは変異を埋め込んだ中身なので、Stop フック（.claude/hooks/stop-check.mjs）は、このプロセスが動いていれば検査しない
 */
export const MUTATION_MARKER = "kit-mutation.pid";

/** 対象のファイル。paths（/ で終わるものはディレクトリ）にあり、extensions のどれかで終わり、exclude（書き方は paths と同じ）に無いもの */
export type Target = { paths: string[]; extensions: string[]; exclude?: string[] };

const isIn = (file: string, paths: string[]) => paths.some((p) => (p.endsWith("/") ? file.startsWith(p) : file === p));

export const isTarget = (file: string, { paths, extensions, exclude = [] }: Target) =>
  extensions.some((e) => file.endsWith(e)) && isIn(file, paths) && !isIn(file, exclude);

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

/** 残してよい生き残りの記録（リポジトリの直下のファイル。無ければ空とみなす）。kit/ ではなく、プロジェクトごとに持つ */
export const ALLOWED_FILE = "kit.mutants.json";

/**
 * 残してよい生き残りの 1 件。行番号は書かず、行の中身（code。前後の空白を除く）と、その中の位置（at。1 から）で指すので、ほかの行が
 * 増えてずれても当たり、その行が変われば当たらなくなる。nth は、ファイルの中の同じ中身の行のうち何番目か（"何番目/全部の数"）。
 * 同じ中身の行が増えると当たらなくなるので、新しい行の生き残りを、前からある行の理由で残すことはない（PR の審査の前は、変えた行に
 * しか変異を当てないので、前からある行の生き残りは出力に無く、数では見分けられない）。change は変異（コマンドの出力の、位置より
 * 後ろ）、reason は残してよい理由
 */
export type AllowedMutant = {
  file: string;
  code: string;
  nth: string;
  at: number;
  change: string;
  reason: string;
};

/** 記録のファイルの中身（JSON を読んだ値）の形を確かめて返す。形が違うか、理由が空なら、何件目かを添えて投げる */
export function parseAllowed(raw: unknown): AllowedMutant[] {
  if (!Array.isArray(raw)) throw new Error(`${ALLOWED_FILE} は、記録の配列にしてください`);
  return raw.map((entry: unknown, i) => {
    const { file, code, nth, at, change, reason } = isRecord(entry) ? entry : {};
    if (
      typeof file !== "string" ||
      typeof code !== "string" ||
      typeof nth !== "string" ||
      typeof at !== "number" ||
      typeof change !== "string" ||
      typeof reason !== "string" ||
      !reason.trim()
    ) {
      throw new Error(
        `${ALLOWED_FILE} の ${i + 1} 件目に、file・code・nth・at・change・reason（空でない理由）がそろっていません`,
      );
    }
    return { file, code, nth, at, change, reason };
  });
}

/** 生き残りの行（「ファイル:行:桁 変異」）の指すもの。形が違えば null（記録では残せない） */
function locate(line: string, read: (file: string) => string): Omit<AllowedMutant, "reason"> | null {
  const found = /(.+?):(\d+):(\d+) (.+)/.exec(line);
  if (!found) return null;
  const [, file, row, column, change] = found;
  const lines = read(String(file)).split("\n");
  const text = String(lines[Number(row) - 1]);
  const code = text.trim();
  const same = lines.flatMap((l, i) => (l.trim() === code ? [i + 1] : []));
  const nth = `${same.indexOf(Number(row)) + 1}/${same.length}`;
  const indent = text.length - text.trimStart().length;
  return { file: String(file), code, nth, at: Number(column) - indent, change: String(change) };
}

const key = (m: Omit<AllowedMutant, "reason">) => JSON.stringify([m.file, m.code, m.nth, m.at, m.change]);

/**
 * 変異を当てるコマンドの出力（生き残りを 1 行に 1 つ）を、記録と突き合わせる。left は記録に無い生き残り、kept は記録にある
 * ものの数、stale はどの生き残りにも当たらなかった記録（全体に当てたときだけ意味がある）。記録
 * 1 件で残せるのは 1 つだけ。read はファイルの今の中身を返す
 */
export function checkSurvivors(output: string, allowed: AllowedMutant[], read: (file: string) => string) {
  const stale = [...allowed];
  const left: string[] = [];
  let kept = 0;
  for (const line of output.split("\n").map((l) => l.trim())) {
    if (!line) continue;
    const found = locate(line, read);
    const i = found ? stale.findIndex((a) => key(a) === key(found)) : -1;
    if (i < 0) left.push(line);
    else {
      stale.splice(i, 1);
      kept++;
    }
  }
  return { left, kept, stale };
}

/** 生き残りを記録に足すときの形（reason は空。理由を書かないと読み込みで止まる） */
export const allowedTemplate = (left: string[], read: (file: string) => string) =>
  left
    .map((line) => locate(line, read))
    .filter((m) => m !== null)
    .map((m) => JSON.stringify({ ...m, reason: "" }))
    .join(",\n");

/** 変異を確かめた結果のファイルの名前（git の管理場所の agent-review/ に置く） */
export const mutantsFile = (pr: string) => `pr-${pr}-mutants.txt`;

/** 変異を確かめた結果のファイルの中身。1 行目は確かめたコミット、後ろは、記録に無い生き残り（1 行に 1 つ） */
export const mutantsText = (head: string, left: string[]) => [`確かめたコミット: ${head}`, ...left, ""].join("\n");

/**
 * 審査の合格を記録してはいけない理由。記録してよければ null。text は結果のファイルの中身（無ければ null）。head の変異を
 * 確かめていないか、記録に無い生き残りがあれば止める
 */
export function mutationBlocker(text: string | null, head: string): string | null {
  if (!text?.startsWith(`確かめたコミット: ${head}\n`)) {
    return "今のコミットの変異を確かめていません。node kit/review-input.mjs から審査をやり直してください";
  }
  const left = text.split("\n").slice(1).filter(Boolean);
  return left.length ? survivorsMessage(left) : null;
}

/** 記録に無い生き残りがあるときの、次にすること */
export const survivorsMessage = (left: string[]) =>
  `生き残った変異（テストが見逃す変更）があります。テストを足して消してください。振る舞いが変わらないなど、残してよいものだけ、その変異に固有の理由を ${ALLOWED_FILE} に足してください（妥当かは審査で見る）\n${left.join("\n")}`;

// Node のプリセットの、ミューテーションテスト（kit/node/mutate.mjs）の判定。変異ごとに流すテストの選び方と、時間切れの当て直し。
// ファイルの読み書きと Stryker の実行は mutate.mjs が行う

/**
 * ファイルの中で、リポジトリのファイルを指す文字（import の指定、子プロセスで動かすスクリプト、設定に挙げたファイルなど）。
 * 名前に使う文字の続き（語の途中、glob の一部）からは始めず、拡張子で終わるものだけを見る
 */
const REFERENCE = /(?<![\w./@*-])(?:\.{1,2}\/)*[\w@-][\w@.-]*(?:\/[\w@.-]+)*\.(?:jsonc?|[cm]?[jt]s)(?![\w.])/g;

/** dir（リポジトリの直下からの道筋。直下は ""）から rel をたどった道筋。リポジトリの外に出れば null */
function joinPath(dir: string, rel: string): string | null {
  const parts = dir ? dir.split("/") : [];
  for (const part of rel.split("/")) {
    if (part === "..") {
      if (!parts.length) return null;
      parts.pop();
    } else if (part !== "." && part !== "") parts.push(part);
  }
  return parts.join("/");
}

/** from の中の文字 ref が指しうる道筋。./ と ../ で始まれば from から、ほかはリポジトリの直下と from の両方から解く */
function candidates(from: string, ref: string): string[] {
  const dir = from.slice(0, Math.max(0, from.lastIndexOf("/")));
  const paths =
    ref.startsWith("./") || ref.startsWith("../") ? [joinPath(dir, ref)] : [joinPath("", ref), joinPath(dir, ref)];
  return [...new Set(paths)].filter(
    (path): path is string => path !== null && !path.split("/").includes("node_modules"),
  );
}

/**
 * 変異を当てたファイルを受け取り、流すテストを返す関数。テスト（tests）から、中に書かれたリポジトリのファイルを指す文字を、
 * たどれる先まで追い、そのファイルにたどり着くテストだけを、tests の並びで返す。たどり着かないテストは、そのファイルを動かさない
 * ので、変異に気づけない。read はファイルの中身を返す（ファイルが無ければ null）。各ファイルは 1 度だけ読む。
 * 道筋を組み立てて読むなど、文字に表れないつながりは、たどれない。そのときは気づけるテストを流さないので、見逃しが多めに出る
 * （見逃しを隠す方には倒れない）
 */
export function testsReaching(tests: string[], read: (path: string) => string | null): (file: string) => string[] {
  const texts = new Map<string, string | null>();
  const text = (path: string) => {
    if (!texts.has(path)) texts.set(path, read(path));
    return texts.get(path) ?? null;
  };
  const reached = new Map<string, Set<string>>();
  const reach = (start: string) => {
    const known = reached.get(start);
    if (known) return known;
    const seen = new Set([start]);
    for (const path of seen) {
      for (const [ref] of (text(path) ?? "").matchAll(REFERENCE)) {
        for (const next of candidates(path, ref)) if (text(next) !== null) seen.add(next);
      }
    }
    reached.set(start, seen);
    return seen;
  };
  return (file) => tests.filter((test) => reach(test).has(file));
}

/**
 * 変異ごとに流すコマンド。テストを並びのとおり 1 つずつ流し、落ちたらそこで止める（変異に気づいた）。落ちたテストはもう 1 度
 * 流し、2 回とも落ちたときだけ気づいたと数える（負荷でまれに落ちるテストで、見逃しを隠さないため。#201）。1 度に流すテストの
 * ファイルは 1 つなので、同時に動くテストの数は、同時に当てる変異の数と同じ。テストが無ければ、何も流さず通す（どの変異も見逃しに
 * なる）
 */
export function testCommand(tests: string[]): string {
  if (!tests.length) return "node -e 0";
  return tests.map((test) => `(node --test "${test}" || node --test "${test}")`).join(" && ");
}

type Position = { line: number; column: number };
/** Stryker の結果の 1 件（使うところだけ。位置は、行・列とも 1 から数える） */
export type MutantResult = {
  fileName: string;
  location: { start: Position; end: Position };
  replacement?: string | undefined;
  mutatorName: string;
  status: string;
};

/** 結果の位置 location を、file の変異だけを当て直す Stryker の範囲（行は 1 から、列は 0 から数える）にする */
export function retryRange(file: string, { start, end }: MutantResult["location"]): string {
  return `${file}:${start.line}:${start.column - 1}-${end.line}:${end.column - 1}`;
}

/** 同じ変異かを見分ける鍵 */
const key = ({ fileName, location: { start, end }, mutatorName, replacement }: MutantResult) =>
  JSON.stringify([fileName, start.line, start.column, end.line, end.column, mutatorName, replacement]);

/**
 * 最初の結果（first）の時間切れを、ほかと並べずに長い上限で当て直した結果（retried）の、同じ変異の結果に置き換える。時間切れは、
 * 変異で終わらなくなったのか、負荷で遅れただけかを見分けられないため（負荷で遅れた変異を、気づいたと数えないように）。
 * 当て直しの範囲に入っただけのほかの変異は使わない。当て直しでも時間切れか、見つからなければ、時間切れのまま
 */
export function settle(first: MutantResult[], retried: MutantResult[]): MutantResult[] {
  const again = new Map(retried.map((r) => [key(r), r]));
  return first.map((r) => (r.status === "Timeout" ? (again.get(key(r)) ?? r) : r));
}

// Node のプリセットの、ミューテーションテスト（kit/node/mutate.mjs）の判定。テストのファイルごとに通った変異の数え方、変異ごとの
// テストの流し方、時間切れの当て直し。Stryker とテストの実行は、mutate.mjs と kit/node/stryker-runner.mjs が行う

/**
 * 同時に当てる変異の数と、最初の実行で同時に流すテストの数（cpus は CPU の数）。CPU の数の半分、最大 4（1 つの変異では、テストのファイルを
 * 1 つずつ流すので、同時に動くテストもこの数。残りは、テストが子プロセスで動かす git や node に回す）。CPU が詰まると、変異が
 * 時間切れになる（#124・#218）
 */
export const workers = (cpus: number) => Math.max(1, Math.min(4, Math.floor(cpus / 2)));

/** 変異の id ごとの、通った回数 */
export type Hits = Record<string, number>;

/**
 * プロセスごとに書き出した、通った変異の回数（kit/node/mutant-hits.mjs）を足し合わせる。形の合わない値は数えない（数え漏れは、
 * その変異に流すテストが減って、見逃しが多めに出る方に倒れる）
 */
export function addHits(dumps: unknown[]): Hits {
  const total: Hits = {};
  for (const dump of dumps) {
    // 回数の表でない値（null、数、文字列など）は、回数（数）の項目が無いので数えない
    for (const [id, n] of Object.entries(dump ?? {})) {
      if (typeof n === "number" && n > 0) total[id] = (total[id] ?? 0) + n;
    }
  }
  return total;
}

/** テストのファイルを 1 つ流した結果 */
export type TestRun = { ok: boolean; output: string; ms: number };

/**
 * 最初の実行（Stryker の dryRun）の結果を、Stryker に返す形にする。テストのファイルを 1 つのテストとし、そのプロセスと子プロセスが
 * 通った変異を、そのテストの分（perTest）にする。Stryker は、変異ごとに、それを通ったテストだけを流し、時間の上限をそのテストの
 * 時間から決め、どのテストも通らない変異を NoCoverage（見逃し）にする。変異は、テストのプロセスを始めるときから有効にするので、
 * テストの外で通った分（static）は無い。テストは速い順に並べる（Stryker は、変異ごとのテストを、この並びで渡す。気づくテストが早く
 * 見つかりやすい。並びが変わっても、遅くなるだけ）。TestStatus は、0 が成功、1 が失敗
 */
export function dryRunResult(runs: (TestRun & { test: string; hits: Hits })[]) {
  const sorted = [...runs].sort((a, b) => a.ms - b.ms);
  return {
    status: "complete",
    tests: sorted.map(({ test, ok, output, ms }) =>
      ok
        ? { id: test, name: test, status: 0, timeSpentMs: ms }
        : { id: test, name: test, status: 1, timeSpentMs: ms, failureMessage: output },
    ),
    mutantCoverage: { static: {}, perTest: Object.fromEntries(sorted.map(({ test, hits }) => [test, hits])) },
  };
}

/**
 * 変異を有効にしたまま、tests を並びのとおり 1 つずつ流し（run）、気づいたら止める。落ちたテストはもう 1 度流し、2 回とも落ちた
 * ときだけ気づいたと数える（負荷でまれに落ちるテストで、見逃しを隠さないため。#201）
 */
export async function runMutant(tests: string[], run: (test: string) => Promise<TestRun>) {
  for (const [i, test] of tests.entries()) {
    if ((await run(test)).ok) continue;
    const again = await run(test);
    if (!again.ok) return { status: "killed", killedBy: [test], failureMessage: again.output, nrOfTests: i + 1 };
  }
  return { status: "survived", nrOfTests: tests.length };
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

/** 同じソースでの生存変異を順不同で照合する。同じ出力が複数ある場合も1件ずつ対応させる。 */
export function compareSurvivors(before: string, after: string) {
  const lines = (text: string) =>
    text
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);
  const previous = lines(before);
  const current: string[] = [];
  for (const line of lines(after)) {
    const index = previous.indexOf(line);
    if (index < 0) current.push(line);
    else previous.splice(index, 1);
  }
  return { previous, current };
}

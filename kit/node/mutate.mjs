// Node のプリセットの、ミューテーションテスト（Stryker）。kit.config.json の mutation.command に書き、kit/review-input.mjs が
// 変えた行の範囲（「ファイル:始めの行-終わりの行」）を引数に付けて実行する。生き残った変異を標準出力に 1 行に 1 つ出す。
// - テストは Stryker に同梱の command runner で流す。変異ごとに流すのは、変異を当てたファイルにたどり着く単体テストだけ（選び方と
//   流し方は kit/node/mutate.ts。たどり着かないテストは、その変異に気づけない）。小さいもの（たいてい軽い）から 1 つずつ流す。
//   流すテストはファイルごとに違うので、Stryker をファイルごとに動かす
// - 同時に当てる変異は CPU の数の半分（1 度に流すテストのファイルは 1 つなので、同時に動くテストも同じ数。残りは、テストが
//   子プロセスで動かす git や node に回す）。CPU が詰まると、変異が時間切れになる（#124・#218）
// - 時間切れは、変異で終わらなくなったのか、負荷で遅れただけかを見分けられない。時間切れの変異だけを、ほかと並べずに長い上限で
//   当て直し、それでも終わらないものを、気づいたと数えて標準エラー出力に挙げる（#218）
// - inPlace: 作業ツリーのファイルを、その場で変異を埋め込んだ中身に書き換え、終わったら戻す。TypeScript 7 では、作業ツリーを
//   写した先（sandbox）の tsconfig を書き換える処理が、TypeScript 6 までの API（parseConfigFileTextToJson）が無くて止まる
//   （stryker-js#6111）。その場で書き換えるときは、この処理を行わない。直った版が出たら外し、/pr-merge で変異を当てるのを、
//   ほかの確かめと並べてよい形に戻す（2026-12-13 に決定、#150）
// - disableTypeChecks: false: 既定では、型の検査を止めるコメントを、すべての JS・TS のファイルの先頭に書き込む。Node は型を
//   検査せずに読むので要らず、その場で書き換えるファイルを、変異を当てるファイルだけにする
import { globSync, readFileSync, statSync } from "node:fs";
import { availableParallelism } from "node:os";
import { relative } from "node:path";
import { Stryker } from "@stryker-mutator/core";
import { retryRange, settle, testCommand, testsReaching } from "./mutate.ts";

const mutate = process.argv.slice(2);
if (!mutate.length) {
  console.error("使い方: node kit/node/mutate.mjs <ファイル>:<始めの行>-<終わりの行> ...");
  process.exit(1);
}
const WORKERS = Math.max(1, Math.floor(availableParallelism() / 2));
const TIMEOUT_MS = 40000;
const RETRY_TIMEOUT_MS = 300000;

/** path がファイルなら中身、無ければ null */
const read = (path) => {
  try {
    return statSync(path).isFile() ? readFileSync(path, "utf8") : null;
  } catch {
    return null;
  }
};
const reaching = testsReaching(globSync("test/**/*.test.ts").toSorted(), read);
/** ranges に、tests を流して変異を当てた結果 */
const run = (ranges, tests, { concurrency, timeoutMS }) =>
  new Stryker({
    mutate: ranges,
    testRunner: "command",
    commandRunner: { command: testCommand(tests) },
    coverageAnalysis: "off",
    inPlace: true,
    disableTypeChecks: false,
    concurrency,
    timeoutMS,
    reporters: [],
    logLevel: "error",
  }).runMutationTest();

const results = [];
for (const [file, ranges] of Map.groupBy(mutate, (range) => range.slice(0, range.lastIndexOf(":")))) {
  const tests = reaching(file).toSorted((a, b) => statSync(a).size - statSync(b).size);
  const first = await run(ranges, tests, { concurrency: WORKERS, timeoutMS: TIMEOUT_MS });
  const timedOut = first.filter((r) => r.status === "Timeout");
  const retried = timedOut.length
    ? await run([...new Set(timedOut.map((r) => retryRange(file, r.location)))], tests, {
        concurrency: 1,
        timeoutMS: RETRY_TIMEOUT_MS,
      })
    : [];
  results.push(...settle(first, retried));
}
for (const { fileName, location, replacement, status } of results) {
  if (status !== "Survived" && status !== "NoCoverage" && status !== "Timeout") continue;
  const { start, end } = location;
  const lines = readFileSync(fileName, "utf8")
    .split("\n")
    .slice(start.line - 1, end.line);
  lines.push((lines.pop() ?? "").slice(0, end.column - 1));
  const original = lines.join("\n").slice(start.column - 1);
  const change = `${original} → ${replacement}`.replace(/\s+/g, " ");
  const line = `${relative(process.cwd(), fileName)}:${start.line}:${start.column} ${change}`;
  if (status === "Timeout") console.error(`時間切れ（当て直しても終わらないので、気づいたと数えた）: ${line}`);
  else console.log(line);
}

// Node のプリセットの、ミューテーションテスト（Stryker）。kit.config.json の mutation.command に書き、kit/review-input.mjs が
// 変えた行の範囲（「ファイル:始めの行-終わりの行」）を引数に付けて実行する。生き残った変異を標準出力に 1 行に 1 つ出す。
// - テストは Stryker に同梱の command runner で、変異ごとに単体テストを流す。変異を当てたファイルを直接 import している
//   テストを、小さいもの（たいてい軽い）から 1 つずつ先に流し、どれも通ったときだけすべて流す（先のテストが落ちれば、
//   すべて流しても落ちるので、結果は変わらずに速い）。
//   先に流すテストはファイルごとに違うので、Stryker をファイルごとに動かす
// - 落ちたテストはもう 1 度流し、2 回とも落ちたときだけ、変異に気づいたと数える。負荷でまれに落ちるテストがあると、本当は
//   見逃している変異を、気づいたと数えてしまうため（#201 で、振る舞いの変わらない変異が 1 度だけそう数えられた）
// - inPlace: 作業ツリーのファイルを、その場で変異を埋め込んだ中身に書き換え、終わったら戻す。TypeScript 7 では、作業ツリーを
//   写した先（sandbox）の tsconfig を書き換える処理が、TypeScript 6 までの API（parseConfigFileTextToJson）が無くて止まる
//   （stryker-js#6111）。その場で書き換えるときは、この処理を行わない。直った版が出たら外し、/pr-merge で変異を当てるのを、
//   ほかの確かめと並べてよい形に戻す（2026-12-13 に決定、#150）
// - disableTypeChecks: false: 既定では、型の検査を止めるコメントを、すべての JS・TS のファイルの先頭に書き込む。Node は型を
//   検査せずに読むので要らず、その場で書き換えるファイルを、変異を当てるファイルだけにする
// - 並列 4・timeoutMS 40000: 並列 8 では、負荷で時間切れになった変異が、殺したと数えられた（#124）。時間切れは、終わらなく
//   なった変異（気づいたと数える）か、負荷のせいかを見分けられないので、標準エラー出力に挙げる
import { globSync, readFileSync, statSync } from "node:fs";
import { relative } from "node:path";
import { Stryker } from "@stryker-mutator/core";

const mutate = process.argv.slice(2);
if (!mutate.length) {
  console.error("使い方: node kit/node/mutate.mjs <ファイル>:<始めの行>-<終わりの行> ...");
  process.exit(1);
}
const ALL = "test/**/*.test.ts";
/** file の変異ごとに流すコマンド */
const testCommand = (file) => {
  const near = globSync(ALL)
    .filter((test) => readFileSync(test, "utf8").includes(`"../${file}"`))
    .sort((a, b) => statSync(a).size - statSync(b).size);
  return [...near, ALL].map((tests) => `(node --test "${tests}" || node --test "${tests}")`).join(" && ");
};
const results = [];
for (const [file, ranges] of Map.groupBy(mutate, (range) => range.slice(0, range.lastIndexOf(":")))) {
  const stryker = new Stryker({
    mutate: ranges,
    testRunner: "command",
    commandRunner: { command: testCommand(file) },
    coverageAnalysis: "off",
    inPlace: true,
    disableTypeChecks: false,
    concurrency: 4,
    timeoutMS: 40000,
    reporters: [],
    logLevel: "error",
  });
  results.push(...(await stryker.runMutationTest()));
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
  if (status === "Timeout") console.error(`時間切れ（気づいたと数えた）: ${line}`);
  else console.log(line);
}

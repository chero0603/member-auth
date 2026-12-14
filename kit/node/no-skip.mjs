// Node のプリセットの、飛ばしたテストの検査（node:test の reporter）。飛ばした（skip）・やり残しにした（todo）テストが 1 つでも
// あれば、ファイルと行を出して失敗させる。ソースの文字列ではなく実行結果で見るので、書き方に依らない。
// 検査（kit.config.json の commands.check）の node --test に、ふだんの reporter と並べて付ける:
//   --test-reporter=dot --test-reporter-destination=stdout
//   --test-reporter=./kit/node/no-skip.mjs --test-reporter-destination=stderr
// only は、--test-only を付けなければ何も絞り込まないので見ない
export default async function* noSkip(events) {
  for await (const { type, data } of events) {
    if (type !== "test:pass" && type !== "test:fail") continue;
    if (data.skip === undefined && data.todo === undefined) continue;
    process.exitCode = 1;
    yield `\n飛ばしたテストがあります。飛ばさずに直すか、要らなければ消してください: ${data.file}:${data.line}: ${data.name}\n`;
  }
}

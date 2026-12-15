// Node のプリセットの、ミューテーションテスト（kit/node/mutate.mjs）の最初の実行で、テストのプロセスとその子プロセスに読み込ませる
// （kit/node/stryker-runner.mjs が NODE_OPTIONS の --import で渡す）。Stryker が変異を埋め込んだコードが数えた、通った変異の回数を、
// プロセスが終わるときに、環境変数 KIT_MUTANT_HITS のフォルダに書き出す。変異を埋め込んだコードを読み込んでいないプロセスでは、
// 何も書かない
import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

const dir = process.env["KIT_MUTANT_HITS"];
if (dir) {
  process.on("exit", () => {
    const hits = globalThis.__stryker__?.mutantCoverage?.static;
    if (hits && Object.keys(hits).length) writeFileSync(join(dir, `${randomUUID()}.json`), JSON.stringify(hits));
  });
}

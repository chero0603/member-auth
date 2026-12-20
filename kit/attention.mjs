// 定期の起動（kit/weekly.mjs と Orca の automation の --precheck）が、Claude Code を起動するかを決める。判定は kit/attention.ts。
// 使い方: node kit/attention.mjs … 開いている Dependabot の PR があるか、既定ブランチの CI の最新が失敗か、週次の変異テストに起票が要れば 0、
//         どれも無ければ 1、調べられなければ（gh が失敗した）2 で終わる。理由を 1 行ずつ出す
import { defaultBranch } from "./default-branch.mjs";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { attention } from "./attention.ts";
import { mutationWatchStatus } from "./mutation-watch.ts";

// 既定ブランチの CI のワークフロー（/issue-run が着手の前に確かめるものと同じ）
const CI_WORKFLOW = "ci";

/** gh を実行し、成功すれば標準出力、失敗すれば null（gh が無いときも） */
const gh = (...args) => {
  const result = spawnSync("gh", args, { encoding: "utf8" });
  if (result.status !== 0) process.stderr.write(result.stderr ?? "");
  return result.status === 0 ? result.stdout : null;
};

let primary;
try {
  primary = defaultBranch();
} catch (error) {
  console.error(error.message);
  process.exit(2);
}
const result = attention(
  // --author で絞らない（検索の API になり、リポジトリを読めないアカウントでも空の一覧で成功する）。絞るのは kit/attention.ts
  gh("pr", "list", "--state", "open", "--limit", "1000", "--json", "number,author"),
  gh("run", "list", "--workflow", CI_WORKFLOW, "--branch", primary, "--limit", "1", "--json", "conclusion"),
  mutationWatchStatus(existsSync(".github/workflows/mutation.yml"), (args) => gh(...args), new Date(), primary),
);
for (const reason of result.reasons) console.log(reason);
process.exit(result.code);

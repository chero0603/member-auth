// 週次の変異テストの見張り（/issue-run の手順 1 が使う）。判定は kit/mutation-watch.ts。開発は止めない。
// 使い方: node kit/mutation-watch.mjs … 起票が要れば理由を出して 0、要らなければ 1、調べられなければ 2 で終わる。
// 週次の変異テストのワークフロー（.github/workflows/mutation.yml）が無いプロジェクトでは、見張らずに 1 で終わる
import { defaultBranch } from "./default-branch.mjs";
import { existsSync } from "node:fs";
import { mutationWatchStatus } from "./mutation-watch.ts";
import { spawnSync } from "node:child_process";

const active = existsSync(".github/workflows/mutation.yml");
let primary;
try {
  if (active) primary = defaultBranch();
} catch (error) {
  console.error(error.message);
  process.exit(2);
}
const result = mutationWatchStatus(
  active,
  (args) => {
    const r = spawnSync("gh", args, { encoding: "utf8" });
    return r.status === 0 ? r.stdout : null;
  },
  new Date(),
  primary,
);
console.log(result.reason);
process.exit(result.code);

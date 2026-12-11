// PreToolUse（Bash）: PR のマージは、最新コミットで CI（ci）とエージェントレビュー（agent-review）が
// 合格しているときだけ通す。合格の後に push すると新しいコミットには agent-review が無いので止まる。
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";

const root = process.env.CLAUDE_PROJECT_DIR ?? process.cwd();
const command = JSON.parse(readFileSync(0, "utf8")).tool_input?.command;
if (typeof command !== "string") process.exit(0);

const block = (reason) => {
  console.error(`マージを止めました: ${reason}`);
  process.exit(2);
};

// gh pr merge 以外の経路（API）でのマージは認めない
if (/\bgh\s+api\b/.test(command) && /\/merge\b|mergePullRequest|enablePullRequestAutoMerge/.test(command)) {
  block("API からのマージはできません。/pr-merge の手順で gh pr merge を使ってください。");
}
const m = command.match(/\bgh\s+pr\s+merge\b([^;&|]*)/);
if (!m) process.exit(0);

const args = m[1].trim().split(/\s+/).filter(Boolean);
if (!args.includes("--squash") && !args.includes("-s")) block("squash マージ（--squash）だけを使います。");
for (const flag of ["--admin", "--auto", "--disable-auto"]) {
  if (args.includes(flag)) block(`${flag} は使えません。`);
}
if (args.some((a) => a === "-R" || a.startsWith("--repo")))
  block("--repo は使えません（このリポジトリの PR だけをマージする）。");
// 対象の PR は番号で明示させる（オプションの値を PR と取り違えないため）
const target = args[0];
if (!target || !/^\d+$/.test(target))
  block("gh pr merge <番号> --squash --delete-branch の形で、PR の番号を最初に書いてください。");

const view = spawnSync("gh", ["pr", "view", target, "--json", "number,headRefOid,isDraft,statusCheckRollup"], {
  cwd: root,
  encoding: "utf8",
});
if (view.status !== 0) block(`PR の状態を取得できませんでした（${view.stderr.trim()}）。`);
const pr = JSON.parse(view.stdout);
if (pr.isDraft) block(`#${pr.number} は下書きです。`);

const rollup = pr.statusCheckRollup ?? [];
const ci = rollup.filter((c) => c.__typename === "CheckRun" && c.name === "ci");
const review = rollup.filter((c) => c.__typename === "StatusContext" && c.context === "agent-review");
const sha = String(pr.headRefOid).slice(0, 7);

if (!ci.length || !ci.every((c) => c.conclusion === "SUCCESS")) {
  block(`#${pr.number} の最新コミット（${sha}）で CI（ci）が合格していません。`);
}
if (!review.length || !review.every((c) => c.state === "SUCCESS")) {
  block(
    `#${pr.number} の最新コミット（${sha}）に agent-review の合格がありません。/pr-merge の手順でレビューを通してください。`,
  );
}

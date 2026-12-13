// Issue の作業のブランチを、最新の origin/main から作る（/issue-run が使う）。使い方: node kit/start-branch.mjs <ブランチ>
// - 元の作業ツリーでは、git switch -c <ブランチ> origin/main
// - worktree の中で、今のブランチにまだ自分のコミットが無い（Orca や Claude Code が worktree に付けた作業用のブランチ）なら、
//   その名前を <ブランチ> に変えて origin/main に合わせる（使わないブランチを残さない）。コミットがあれば変えずに止まる
import { spawnSync } from "node:child_process";

const git = (...args) => spawnSync("git", args, { encoding: "utf8" });
const out = (...args) => git(...args).stdout.trim();
const stop = (message) => {
  console.error(message);
  process.exit(1);
};

const branch = process.argv[2] ?? "";
if (!/^[\w./-]+$/.test(branch) || git("check-ref-format", "--branch", branch).status !== 0) {
  stop("使い方: node kit/start-branch.mjs <ブランチ>");
}
if (out("status", "--porcelain")) stop("未コミットの変更があります。片付けてから実行してください。");
if (git("fetch", "-q", "origin", "main").status !== 0) stop("origin の main を取得できませんでした。");

// worktree の中では、.git がファイルで、git dir と共通の git dir が違う
const inWorktree =
  out("rev-parse", "--absolute-git-dir") !== out("rev-parse", "--path-format=absolute", "--git-common-dir");
const current = out("branch", "--show-current");
if (current === branch) {
  console.log(`すでに ${branch} にいます。`);
  process.exit(0);
}
if (!inWorktree || !current) {
  if (git("switch", "-q", "-c", branch, "origin/main").status !== 0) stop(`${branch} を作れませんでした。`);
  console.log(`${branch} を origin/main から作りました。`);
  process.exit(0);
}
if (out("rev-list", "--count", "origin/main..HEAD") !== "0") {
  stop(`この worktree のブランチ（${current}）にはコミットがあります。変えずに止まります。`);
}
if (git("branch", "-m", branch).status !== 0) stop(`${current} の名前を ${branch} に変えられませんでした。`);
if (git("reset", "-q", "--keep", "origin/main").status !== 0)
  stop(`${branch} を origin/main に合わせられませんでした。`);
console.log(`worktree の作業用のブランチ（${current}）を ${branch} に変え、origin/main に合わせました。`);

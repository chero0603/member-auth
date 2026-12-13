// マージの後始末（/pr-merge の手順 4）。使い方: node kit/finish-branch.mjs <PR 番号>
// PR がマージ済みなら、origin を取ってきて（GitHub が消したブランチは手元の追跡からも消す）、
// - 元の作業ツリーでは main に切り替えて origin/main まで進め、
// - worktree の中では origin/main に切り離して合わせ（main はほかの作業ツリーが使っているので触れない）、
// マージしたブランチを手元から消す（手元の先頭が PR の先頭と同じときだけ。違えば、マージに入っていないコミットがあるので残す）
import { execFileSync, spawnSync } from "node:child_process";

const git = (...args) => spawnSync("git", args, { encoding: "utf8" });
const out = (...args) => git(...args).stdout.trim();
const stop = (message) => {
  console.error(message);
  process.exit(1);
};

const number = process.argv[2] ?? "";
if (!/^\d+$/.test(number)) stop("使い方: node kit/finish-branch.mjs <PR 番号>");
let pr;
try {
  pr = JSON.parse(
    execFileSync("gh", ["pr", "view", number, "--json", "state,headRefName,headRefOid"], { encoding: "utf8" }),
  );
} catch {
  stop(`PR #${number} を読めませんでした。`);
}
if (pr.state !== "MERGED") stop(`PR #${number} はまだマージされていません（${pr.state}）。`);
if (out("status", "--porcelain")) stop("未コミットの変更があります。片付けてから実行してください。");
if (git("fetch", "-q", "--prune", "origin").status !== 0) stop("origin を取得できませんでした。");

// worktree の中では、.git がファイルで、git dir と共通の git dir が違う
const inWorktree =
  out("rev-parse", "--absolute-git-dir") !== out("rev-parse", "--path-format=absolute", "--git-common-dir");
if (inWorktree) {
  if (git("switch", "-q", "--detach", "origin/main").status !== 0) stop("origin/main に合わせられませんでした。");
  console.log("worktree を origin/main に合わせました（ブランチからは切り離しています）。");
} else {
  if (git("switch", "-q", "main").status !== 0 || git("merge", "-q", "--ff-only", "origin/main").status !== 0) {
    stop("main に切り替えて origin/main まで進められませんでした。");
  }
  console.log("main に切り替え、origin/main まで進めました。");
}

const branch = pr.headRefName;
const local = git("rev-parse", "--verify", "-q", `refs/heads/${branch}`);
if (local.status !== 0) {
  console.log(`手元に ${branch} はありません。`);
} else if (local.stdout.trim() !== pr.headRefOid) {
  console.log(`手元の ${branch} は PR の先頭と違う（マージに入っていないコミットがある）ので残します。`);
} else if (git("branch", "-q", "-D", branch).status !== 0) {
  stop(`${branch} を消せませんでした（ほかの作業ツリーが使っていないか確かめてください）。`);
} else {
  console.log(`マージした ${branch} を手元から消しました。`);
}

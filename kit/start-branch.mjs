// Issue の作業のブランチを、最新の origin/main から作る（/issue-run が使う）。使い方: node kit/start-branch.mjs <ブランチ>
// - 元の作業ツリーでは、git switch -c <ブランチ> origin/main
// - worktree の中で、今のブランチが worktree を作ったツール（Orca や Claude Code）の付けた作業用のブランチ（まだ自分のコミットが
//   無く、GitHub に同じ名前のブランチが無く、追跡先が無いか origin/main）なら、その名前を <ブランチ> に変えて origin/main に
//   合わせる（使わないブランチを残さない）。コミットがあれば変えずに止まる。ほかのブランチは残して、新しく作る
// どちらでも追跡先は付けない（push は git push -u origin <ブランチ> で行い、追跡先はそのとき付く）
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

/** <ブランチ> を origin/main から新しく作って終える */
const create = (note) => {
  if (git("switch", "-q", "--no-track", "-c", branch, "origin/main").status !== 0)
    stop(`${branch} を作れませんでした。`);
  console.log(`${note}${branch} を origin/main から作りました。`);
  process.exit(0);
};

// worktree の中では、.git がファイルで、git dir と共通の git dir が違う
const inWorktree =
  out("rev-parse", "--absolute-git-dir") !== out("rev-parse", "--path-format=absolute", "--git-common-dir");
const current = out("branch", "--show-current");
if (current === branch) {
  console.log(`すでに ${branch} にいます。`);
  process.exit(0);
}
if (!inWorktree || !current) create("");
if (out("rev-list", "--count", "origin/main..HEAD") !== "0") {
  stop(`この worktree のブランチ（${current}）にはコミットがあります。変えずに止まります。`);
}

const upstream = git("rev-parse", "--abbrev-ref", `${current}@{upstream}`);
const tracked = upstream.status === 0 ? upstream.stdout.trim() : "";
// --exit-code は、合うブランチが無いと 2 で終わる
const remote = git("ls-remote", "--exit-code", "origin", `refs/heads/${current}`).status;
if (remote !== 0 && remote !== 2) stop("origin のブランチを確かめられませんでした。");
if (remote === 0 || !["", "origin/main", `origin/${current}`].includes(tracked)) {
  create(`${current} は worktree の作業用のブランチではないので残し、`);
}

if (git("branch", "-m", branch).status !== 0) stop(`${current} の名前を ${branch} に変えられませんでした。`);
if (tracked && git("branch", "--unset-upstream").status !== 0) stop(`${branch} の追跡先を外せませんでした。`);
if (git("reset", "-q", "--keep", "origin/main").status !== 0) {
  stop(`${branch} を origin/main に合わせられませんでした。`);
}
console.log(`worktree の作業用のブランチ（${current}）を ${branch} に変え、origin/main に合わせました。`);

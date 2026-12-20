// マージの後始末（/pr-merge の手順 4）。使い方: node kit/finish-branch.mjs <PR 番号>
// PR がマージ済みなら、origin を取ってきて（GitHub が消したブランチは手元の追跡からも消す）、
// - 元の作業ツリーでは 既定ブランチ に切り替えて origin/<既定> まで進め、
// - worktree の中では origin/<既定> に切り離して合わせ（既定ブランチ はほかの作業ツリーが使っているので触れない）、
// マージしたブランチを手元から消す（手元の先頭が PR の先頭と同じときだけ。違えば、マージに入っていないコミットがあるので残す）。
// 最後に、手元で確かめたときと違う 既定ブランチ に入っていたら（関門とマージのあいだの一瞬に別の PR が入った）、その 既定ブランチ で
// commands.test を流す。落ちたら 0 以外で終わる
import { defaultBranch } from "./default-branch.mjs";
import { execFileSync, spawnSync } from "node:child_process";
import { mergeGap } from "./gate.ts";
import { loadConfig } from "./load-config.mjs";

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
    execFileSync("gh", ["pr", "view", number, "--json", "state,baseRefName,headRefName,headRefOid,mergeCommit"], {
      encoding: "utf8",
    }),
  );
} catch {
  stop(`PR #${number} を読めませんでした。`);
}
const primary = defaultBranch();
if (pr.baseRefName !== primary || pr.headRefName === primary) stop("PR の対象と既定ブランチが一致しません。");
if (pr.state !== "MERGED") stop(`PR #${number} はまだマージされていません（${pr.state}）。`);
if (out("status", "--porcelain")) stop("未コミットの変更があります。片付けてから実行してください。");
if (git("fetch", "-q", "--prune", "origin").status !== 0) stop("origin を取得できませんでした。");

// worktree の中では、.git がファイルで、git dir と共通の git dir が違う
const inWorktree =
  out("rev-parse", "--absolute-git-dir") !== out("rev-parse", "--path-format=absolute", "--git-common-dir");
if (inWorktree) {
  if (git("switch", "-q", "--detach", `origin/${primary}`).status !== 0)
    stop(`origin/${primary} に合わせられませんでした。`);
  console.log(`worktree を origin/${primary} に合わせました（ブランチからは切り離しています）。`);
} else {
  if (git("switch", "-q", primary).status !== 0 || git("merge", "-q", "--ff-only", `origin/${primary}`).status !== 0) {
    stop(`${primary} に切り替えて origin/${primary} まで進められませんでした。`);
  }
  console.log(`${primary} に切り替え、origin/${primary} まで進めました。`);
}

const branch = pr.headRefName;
const local = git("rev-parse", "--verify", "-q", `refs/heads/${branch}`);
if (local.status !== 0) {
  console.log(`手元に ${branch} はありません。`);
} else if (local.stdout.trim() !== pr.headRefOid) {
  console.log(`手元の ${branch} は PR の先頭と違う（マージに入っていないコミットがある）ので残します。`);
} else if (git("branch", "-q", "-D", branch).status !== 0) {
  // 失敗として終わるが、下の確かめ直しは行う
  console.error(`${branch} を消せませんでした（ほかの作業ツリーが使っていないか確かめてください）。`);
  process.exitCode = 1;
} else {
  console.log(`マージした ${branch} を手元から消しました。`);
}

/** PR の先頭の local-test の記録。読めなければ undefined */
function localTest() {
  try {
    const path = `repos/{owner}/{repo}/commits/${pr.headRefOid}/status`;
    const { statuses } = JSON.parse(execFileSync("gh", ["api", path], { encoding: "utf8" }));
    return statuses.find((s) => s.context === "local-test");
  } catch {
    return undefined;
  }
}
const parent = git("rev-parse", "--verify", "-q", `${pr.mergeCommit?.oid}^`);
const gap = mergeGap(localTest(), parent.status === 0 ? parent.stdout.trim() : null, primary);
if (gap) {
  const { commands } = loadConfig();
  console.log(`${gap}。今の ${primary} で、通しの確かめ（${commands.test}）を流します。`);
  for (const command of [commands.install, commands.test]) {
    if (spawnSync(command, { stdio: "inherit", shell: true }).status !== 0) {
      stop(`${primary} で ${command} が失敗しました。次の作業より先に、原因を調べて ${primary} を直してください。`);
    }
  }
  console.log(`今の ${primary} で、通しの確かめに合格しました。`);
}

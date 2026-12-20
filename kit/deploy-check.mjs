// デプロイの前の確かめ（人が打つデプロイのコマンドの最初に、&& でつないで動かす）。使い方: node kit/deploy-check.mjs
// 本番に出すのは、検査と審査を通ったことを 既定ブランチの ci が確かめたコミットだけにする。既定ブランチの ci は、検査（ci ジョブ）と、
// 各マージの検査・審査の記録の照合（audit ジョブ。kit/merge.mjs --audit）を行う。次のどれかに当たれば 1 で止まる:
// 未コミットの変更がある / origin の 既定ブランチ を取得できない / HEAD が最新の origin/<既定> と違う /
// そのコミットの 既定ブランチ への push の ci の run が無い・終わっていない・成功していない / ci・audit のジョブが成功していない /
// GitHub を読めない
import { defaultBranch } from "./default-branch.mjs";
import { spawnSync } from "node:child_process";
import { setTimeout } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { ciPassed } from "./gate.ts";
import { repoName } from "./load-config.mjs";

const [mode, number, reviewed, ...extra] = process.argv.slice(2);
const after = mode === "--after-merge";
const stop = (reason, fix) => {
  console.error(`${after ? "マージ後の確認は未完了です" : "デプロイを止めました"}: ${reason}\n${fix}`);
  process.exit(1);
};
const run = (cmd, args) => {
  const r = spawnSync(cmd, args, { encoding: "utf8" });
  return { ok: r.status === 0, out: (r.stdout ?? "").trim(), err: (r.stderr ?? "").trim() };
};

// 未追跡のファイル（新しいマイグレーションなど）を出さない設定でも見つけるよう、--untracked-files=all を付ける
const status = run("git", ["status", "--porcelain", "--untracked-files=all"]);
if (!status.ok) stop(`手元の変更を調べられませんでした（${status.err}）。`, "git のリポジトリの中で実行してください。");
if (status.out) {
  stop(
    "未コミットの変更があります。",
    "本番に出す変更は PR でマージしてください。要らない変更は片付けてから（git stash -u など）、もう一度実行してください。",
  );
}
const primary = defaultBranch();
if (!run("git", ["fetch", "-q", "origin", primary]).ok) {
  stop(`origin の ${primary} を取得できませんでした。`, "ネットワークと gh・git のログインを確かめてください。");
}
const head = run("git", ["rev-parse", "HEAD"]).out;
const main = run("git", ["rev-parse", `origin/${primary}`]).out;
if (!head || head !== main) {
  stop(
    `手元（${head.slice(0, 7)}）が最新の origin/${primary}（${main.slice(0, 7)}）と違います。`,
    `git switch ${primary} && git pull --ff-only で ${primary} を最新にしてから、もう一度実行してください。`,
  );
}

let repo;
try {
  repo = repoName();
} catch (e) {
  stop(e.message, "gh のログインを確かめてください。");
}
const api = (path) => {
  const r = run("gh", ["api", `repos/${repo}/${path}`]);
  if (!r.ok) stop(`GitHub を読めませんでした（${r.err}）。`, "gh のログインとネットワークを確かめてください。");
  return JSON.parse(r.out);
};
if (mode !== undefined) {
  if (!after || !/^[1-9]\d*$/.test(number ?? "") || !/^[a-f0-9]{40}$/.test(reviewed ?? "") || extra.length)
    stop("引数が違います。", "マージ後は --after-merge <PR> <審査した SHA> を指定してください。");
  const result = run("gh", [
    "pr",
    "view",
    number,
    "--repo",
    repo,
    "--json",
    "state,baseRefName,headRefOid,mergeCommit",
  ]);
  const pr = result.ok && JSON.parse(result.out);
  if (pr.state !== "MERGED" || pr.baseRefName !== primary || pr.headRefOid !== reviewed || pr.mergeCommit?.oid !== head)
    stop(
      `審査した PR のマージコミットと最新の ${primary} を照合できません。`,
      `PR と ${primary} の SHA を確認してください。`,
    );
}
const success = (item) => item?.status === "completed" && item.conclusion === "success";
// Actions への登録待ちを含め、マージ後だけ最長約 15 分待つ。人のデプロイ前検査は即答する。
let latest;
for (let i = 0; ; i++) {
  [latest] = api(
    `actions/workflows/ci.yml/runs?event=push&branch=${primary}&head_sha=${head}&per_page=1`,
  ).workflow_runs;
  if (
    !after ||
    i >= 60 ||
    (latest && !["queued", "in_progress", "waiting", "pending", "requested"].includes(latest.status))
  )
    break;
  await setTimeout(15000);
}
const url = `https://github.com/${repo}/actions/workflows/ci.yml`;
if (!latest || latest.head_branch !== primary || latest.event !== "push" || latest.head_sha !== head) {
  stop(
    `${head.slice(0, 7)} の ${primary} の ci がありません。`,
    `GitHub の Actions（${url}）で、この ${primary} の ci を確かめてください。`,
  );
}
if (latest.status !== "completed") {
  stop(
    `${head.slice(0, 7)} の ${primary} の ci が、まだ終わっていません。`,
    "終わるのを待ってから、もう一度実行してください。",
  );
}
const { jobs, total_count } = api(`actions/runs/${latest.id}/attempts/${latest.run_attempt}/jobs`);
const failed = ["ci", "audit"].filter((name) => !jobs.some((job) => job.name === name && success(job)));
if (
  !success(latest) ||
  failed.length ||
  (total_count !== undefined && total_count !== jobs.length) ||
  !ciPassed(
    jobs.find((job) => job.name === "ci"),
    jobs.find((job) => job.name === "audit"),
    "push",
  )
) {
  stop(
    `${head.slice(0, 7)} の ${primary} の ci が成功していません（${failed.join("・") || (success(latest) ? "必須工程が未確認" : latest.conclusion)}）。`,
    `原因を ${url} で確かめ、${primary} を直す PR をマージして、その ${primary} の ci が成功してから、もう一度実行してください。`,
  );
}
if (after) {
  console.log(`${primary} ${head} の ci・audit 成功 https://github.com/${repo}/actions/runs/${latest.id}`);
  const report = spawnSync(process.execPath, [fileURLToPath(new URL("./deploy-pending.mjs", import.meta.url)), head], {
    stdio: "inherit",
  });
  if (report.status !== 0) stop("デプロイ要否が未確認です。", "本番操作は行いません。");
} else console.log(`${head.slice(0, 7)} の ${primary} の ci・audit の成功を確かめました。デプロイを続けます。`);

// デプロイの前の確かめ（人が打つデプロイのコマンドの最初に、&& でつないで動かす）。使い方: node kit/deploy-check.mjs
// 本番に出すのは、検査と審査を通ったことを main の ci が確かめたコミットだけにする。main の ci は、検査（ci ジョブ）と、
// 各マージの検査・審査の記録の照合（audit ジョブ。kit/merge.mjs --audit）を行う。次のどれかに当たれば 1 で止まる:
// 未コミットの変更がある / origin の main を取得できない / HEAD が最新の origin/main と違う /
// そのコミットの main への push の ci の run が無い・終わっていない・成功していない / ci・audit のジョブが成功していない /
// GitHub を読めない
import { spawnSync } from "node:child_process";
import { repoName } from "./load-config.mjs";

const stop = (reason, fix) => {
  console.error(`デプロイを止めました: ${reason}\n${fix}`);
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
if (!run("git", ["fetch", "-q", "origin", "main"]).ok) {
  stop("origin の main を取得できませんでした。", "ネットワークと gh・git のログインを確かめてください。");
}
const head = run("git", ["rev-parse", "HEAD"]).out;
const main = run("git", ["rev-parse", "origin/main"]).out;
if (!head || head !== main) {
  stop(
    `手元（${head.slice(0, 7)}）が最新の origin/main（${main.slice(0, 7)}）と違います。`,
    "git switch main && git pull --ff-only で main を最新にしてから、もう一度実行してください。",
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
const success = (item) => item?.status === "completed" && item.conclusion === "success";
const [latest] = api(`actions/workflows/ci.yml/runs?event=push&branch=main&head_sha=${head}&per_page=1`).workflow_runs;
const url = `https://github.com/${repo}/actions/workflows/ci.yml`;
if (!latest || latest.event !== "push" || latest.head_sha !== head) {
  stop(
    `${head.slice(0, 7)} の main の ci がありません。`,
    `GitHub の Actions（${url}）で、この main の ci を確かめてください。`,
  );
}
if (latest.status !== "completed") {
  stop(
    `${head.slice(0, 7)} の main の ci が、まだ終わっていません。`,
    "終わるのを待ってから、もう一度実行してください。",
  );
}
const { jobs } = api(`actions/runs/${latest.id}/attempts/${latest.run_attempt}/jobs`);
const failed = ["ci", "audit"].filter((name) => !jobs.some((job) => job.name === name && success(job)));
if (!success(latest) || failed.length) {
  stop(
    `${head.slice(0, 7)} の main の ci が成功していません（${failed.join("・") || latest.conclusion}）。`,
    `原因を ${url} で確かめ、main を直す PR をマージして、その main の ci が成功してから、もう一度実行してください。`,
  );
}
console.log(`${head.slice(0, 7)} の main の ci・audit の成功を確かめました。デプロイを続けます。`);

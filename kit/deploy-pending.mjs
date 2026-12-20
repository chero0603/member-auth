// 本番へのデプロイが要るか（/issue-run の手順 8、/issue-loop の最後のまとめが使う）。使い方: node kit/deploy-pending.mjs
// 人がデプロイしたときに動かす deployed タグ（origin のもの）から origin/<既定> までに、本番に出るファイル（kit.config.json の
// deployPaths）を変えたコミットがあれば、その一覧を出す。無ければ無いと、タグが無ければまだ分からないと、タグのコミットが
// origin/<既定> に入っていなければ本番と 既定ブランチ が違うと出す（どれも 0 で終わる）。
// deployPaths が無いときと、origin を読めないときは 1 で止まる
import { defaultBranch } from "./default-branch.mjs";
import { spawnSync } from "node:child_process";
import { loadConfig } from "./load-config.mjs";

// マージ後だけ、監査した SHA と比較先をそろえ、要否が分からなければ未完了にする。
const [expected] = process.argv.slice(2);
const TAG = "refs/tags/deployed";

const stop = (message) => {
  console.error(message);
  process.exit(1);
};
const top = spawnSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" });
if (top.status !== 0) stop("git のリポジトリの中で実行してください。");
const root = top.stdout.trim();
// パス（deployPaths）はリポジトリの直下から数えるので、git も直下で動かす
const git = (...args) => spawnSync("git", args, { cwd: root, encoding: "utf8" });

let config;
try {
  config = loadConfig(root);
} catch (e) {
  stop(e.message);
}
const paths = config.deployPaths;
if (!paths) stop("kit.config.json に本番に出るファイル（deployPaths）が無いので、デプロイが要るかは分かりません。");

// 手元のタグではなく origin のタグを見る（ほかの場所でデプロイすると手元のタグは古いままで、動いたタグは git fetch でも
// 取り直されないため）
const primary = defaultBranch();
const remote = git("ls-remote", "origin", TAG);
if (remote.status !== 0) stop(`origin を読めませんでした（${remote.stderr.trim()}）。`);
const tagged = remote.stdout.split("\n").find((line) => line.endsWith(`\t${TAG}`));
if (!tagged) {
  console.log("まだ分かりません（次のデプロイの後から分かります）。");
  process.exit(expected === undefined ? 0 : 1);
}
const deployed = tagged.split("\t")[0];

// タグの指すコミットと origin の 既定ブランチ を取ってくる。手元のタグは書き換えない（--no-tags）
const fetched = git("fetch", "-q", "--no-tags", "origin", primary, TAG);
if (fetched.status !== 0) stop(`origin から取ってこられませんでした（${fetched.stderr.trim()}）。`);
if (
  expected !== undefined &&
  (!/^[a-f0-9]{40}$/.test(expected) || git("rev-parse", `origin/${primary}`).stdout.trim() !== expected)
)
  stop(`監査した SHA と origin/${primary} が違うためデプロイ要否は未確認です。`);
const target = expected ?? `origin/${primary}`;
const log = git("log", "--format=%h %s", `${deployed}..${target}`, "--", ...paths);
if (log.status !== 0) stop(`deployed タグから origin/${primary} までを読めませんでした（${log.stderr.trim()}）。`);
// 既定ブランチ 以外（ブランチや、既定ブランチ に入れていないコミット）からデプロイしたときは、本番に 既定ブランチ に無いものがあり、
// 上の一覧（既定ブランチ にあってタグに無いもの）だけでは足りない。0 は入っている、1 は入っていない
const merged = git("merge-base", "--is-ancestor", deployed, target);
if (merged.status !== 0 && merged.status !== 1)
  stop(`deployed タグのコミットを読めませんでした（${merged.stderr.trim()}）。`);

const commits = log.stdout.trim();
if (merged.status === 1) {
  if (expected !== undefined) stop(`deployed タグが監査した ${primary} に含まれず、デプロイ要否は未確認です。`);
  console.log(
    `deployed タグのコミットは origin/${primary} に入っていません（${primary} 以外からデプロイした）。本番と origin/${primary} は中身が違うので、origin/${primary} をデプロイし直すかを人が確かめてください。`,
  );
}
if (commits) {
  console.log(`デプロイが要ります。deployed タグから origin/${primary} までに ${paths.join("・")} を変えたコミット:`);
  for (const line of commits.split("\n")) console.log(`  ${line}`);
} else if (merged.status === 0) {
  console.log(
    `デプロイするものはありません（deployed タグから origin/${primary} まで、${paths.join("・")} の変更は無い）。`,
  );
}

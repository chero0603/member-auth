// 審査（/pr-merge）の合格を、PR の最新のコミットに agent-review として記録する。説明に、審査した PR の差分の指紋
// （kit/review-fingerprint.mjs）を入れ、マージの関門（.claude/hooks/merge-gate.mjs）が今の差分の指紋と比べる。
// 使い方: node kit/review-record.mjs <PR 番号>                     … 審査に合格した、今の PR の差分を記録する
//         node kit/review-record.mjs <PR 番号> --carry <前の SHA>  … main を取り込んだあと、前のコミットの合格を
//                                                                   引き継ぐ（PR の差分の指紋が同じときだけ）
// kit.config.json に mutation があれば、生き残った変異のすべてに許容する理由があるときだけ記録する（kit/mutation.ts）
// Claude Code が gh api で statuses に直接書き込むことは関門が止める。記録するのは、このスクリプトと node kit/verify.mjs の
// 子プロセスだけ（このフックを通らない）
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { agentReviewBlocker, agentReviewDescription } from "./gate.ts";
import { loadConfig, repoName } from "./load-config.mjs";
import { mutantsFile, mutationBlocker } from "./mutation.ts";
import { diffFingerprint } from "./review-fingerprint.mjs";

const REPO = repoName();

/** git・gh を実行し、出力を受け取る。シェルを通さない */
const capture = (cmd, args) => {
  const r = spawnSync(cmd, args, { encoding: "utf8" });
  return { ok: r.status === 0, out: (r.stdout ?? "").trim(), err: (r.stderr ?? "").trim() };
};
const stop = (message) => {
  console.error(message);
  process.exit(1);
};

const [number, flag, since] = process.argv.slice(2);
const usage =
  !/^\d+$/.test(number ?? "") || (flag !== undefined && (flag !== "--carry" || !/^[0-9a-f]{40}$/.test(since ?? "")));
if (usage) stop("使い方: node kit/review-record.mjs <PR 番号> [--carry <前に審査した 40 文字の SHA>]");

const pr = capture("gh", ["pr", "view", number, "--json", "headRefName,headRefOid,comments"]);
if (!pr.ok) stop(`PR を読めませんでした（${pr.err}）。`);
const { headRefName, headRefOid, comments } = JSON.parse(pr.out);
// 記録するコミットと、指紋を計算する中身を、PR の最新のコミットにそろえる
const head = capture("git", ["rev-parse", "HEAD"]).out;
if (capture("git", ["branch", "--show-current"]).out !== headRefName || head !== headRefOid) {
  stop(
    "手元の HEAD が PR の最新のコミットではありません。push するか、gh pr checkout で最新にしてから実行してください。",
  );
}
if (capture("git", ["status", "--porcelain"]).out)
  stop("未コミットの変更があります。コミットして push してから実行してください。");
if (!capture("git", ["fetch", "-q", "origin", "main"]).ok) {
  stop("origin の main を取得できませんでした。ネットワークを確かめて、もう一度実行してください。");
}
const fingerprint = diffFingerprint("origin/main", head);
if (!fingerprint) stop("PR の差分を読めませんでした（main との差分が無いか、git diff が失敗しました）。");

if (flag === "--carry") {
  const status = capture("gh", ["api", `repos/${REPO}/commits/${since}/status`]);
  if (!status.ok) stop(`前のコミットの記録を読めませんでした（${status.err}）。`);
  const prev = JSON.parse(status.out).statuses?.find((s) => s.context === "agent-review");
  const reason = agentReviewBlocker(prev && { state: prev.state, description: prev.description ?? "" }, fingerprint);
  if (reason) stop(`前のコミット（${since.slice(0, 7)}）の合格を引き継げません: ${reason}`);
} else if (loadConfig().mutation) {
  const file = join(capture("git", ["rev-parse", "--git-dir"]).out, "agent-review", mutantsFile(number));
  const written = comments.filter((c) => c.viewerDidAuthor).map((c) => c.body);
  const reason = mutationBlocker(existsSync(file) ? readFileSync(file, "utf8") : null, head, written);
  if (reason) stop(`合格を記録できません: ${reason}`);
}

const posted = capture("gh", [
  "api",
  `repos/${REPO}/statuses/${head}`,
  "-f",
  "state=success",
  "-f",
  "context=agent-review",
  "-f",
  `description=${agentReviewDescription(fingerprint)}`,
]);
if (!posted.ok) stop(`agent-review を記録できませんでした（${posted.err}）。`);
const carried = flag === "--carry" ? `。${since.slice(0, 7)} から引き継ぎ` : "";
console.log(
  `#${number} の ${head.slice(0, 7)} に agent-review の合格を記録しました（差分 ${fingerprint.slice(0, 7)}${carried}）。`,
);

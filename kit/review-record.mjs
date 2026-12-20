// 審査（/pr-merge）の合格を、PR の最新のコミットに agent-review として記録する。説明に、審査した PR の差分の指紋
// （kit/review-fingerprint.mjs）を入れ、マージの関門（kit/merge.mjs）が今の差分の指紋と比べる。
// 使い方: node kit/review-record.mjs <PR 番号>                     … 審査に合格した、今の PR の差分を記録する
//         node kit/review-record.mjs <PR 番号> --carry <前の SHA>  … 既定ブランチ を取り込んだあと、前のコミットの合格を
//                                                                   引き継ぐ（PR の差分の指紋が同じときだけ）
// Claude Code が gh api で statuses に直接書き込むことは関門が止める。記録するのは、このスクリプトと node kit/verify.mjs の
// 子プロセスだけ（このフックを通らない）
import { defaultBranch } from "./default-branch.mjs";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { agentReviewBlocker, agentReviewDescription } from "./gate.ts";
import { reviewProblem, reviewVerdict } from "./review-adapter.ts";
import { loadConfig, repoName } from "./load-config.mjs";
import { diffFingerprint } from "./review-fingerprint.mjs";

const REPO = repoName();

/** git・gh を実行し、出力を受け取る。シェルを通さない */
const capture = (cmd, args) => {
  const r = spawnSync(cmd, args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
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

const primary = defaultBranch();
const pr = capture("gh", ["pr", "view", number, "--json", "baseRefName,headRefName,headRefOid,comments"]);
if (!pr.ok) stop(`PR を読めませんでした（${pr.err}）。`);
const { baseRefName, headRefName, headRefOid, comments } = JSON.parse(pr.out);
if (baseRefName !== primary) stop("PR の対象が既定ブランチと違います。");
// 記録するコミットと、指紋を計算する中身を、PR の最新のコミットにそろえる
const head = capture("git", ["rev-parse", "HEAD"]).out;
if (capture("git", ["branch", "--show-current"]).out !== headRefName || head !== headRefOid) {
  stop(
    "手元の HEAD が PR の最新のコミットではありません。push するか、gh pr checkout で最新にしてから実行してください。",
  );
}
if (capture("git", ["status", "--porcelain"]).out)
  stop("未コミットの変更があります。コミットして push してから実行してください。");
if (!capture("git", ["fetch", "-q", "origin", primary]).ok) {
  stop(`origin の ${primary} を取得できませんでした。ネットワークを確かめて、もう一度実行してください。`);
}
const fingerprint = diffFingerprint(`origin/${primary}`, head);
if (!fingerprint) stop(`PR の差分を読めませんでした（${primary} との差分が無いか、git diff が失敗しました）。`);

if (flag === "--carry") {
  const status = capture("gh", ["api", `repos/${REPO}/commits/${since}/status`]);
  if (!status.ok) stop(`前のコミットの記録を読めませんでした（${status.err}）。`);
  const prev = JSON.parse(status.out).statuses?.find((s) => s.context === "agent-review");
  const reason = agentReviewBlocker(prev && { state: prev.state, description: prev.description ?? "" }, fingerprint);
  if (reason) stop(`前のコミット（${since.slice(0, 7)}）の合格を引き継げません: ${reason}`);
} else {
  const file = join(capture("git", ["rev-parse", "--git-dir"]).out, "agent-review", `pr-${number}-head.txt`);
  const verdict = existsSync(file) ? readFileSync(file, "utf8") : "";
  if (!verdict.startsWith(`判定 ${head} `))
    stop("今のコミットの審査入力がありません。node kit/review-input.mjs からやり直してください。");
  const security = verdict.includes("セキュリティ合格");
  const target = { head, fingerprint, security };
  if (verdict !== reviewVerdict(target)) stop("審査後に差分が変わりました。審査入力からやり直してください。");
  const me = capture("gh", ["api", "user", "--jq", ".login"]);
  const latest = comments?.findLast((c) => c.author?.login === me.out && c.body.startsWith("## 審査の結果（"));
  if (!me.ok || !me.out || latest?.body.trimEnd().split("\n").at(-1) !== verdict)
    stop(
      "今のコミットの審査結果コメントを確認できません。合格した場合だけ、審査入力で示した判定行を末尾に付けてください。",
    );
  const changes = capture("git", ["diff", "--name-status", "-z", "--no-renames", `origin/${primary}...${head}`]);
  const diff = capture("git", ["diff", `origin/${primary}...${head}`]);
  if (!changes.ok || !diff.ok) stop("審査対象を読めません。");
  const base = capture("git", ["merge-base", `origin/${primary}`, head]);
  if (!base.ok) stop("差分の分岐点を読めません。");
  const revisions = new Map();
  const fields = changes.out.split("\0");
  for (let i = 0; i + 1 < fields.length; i += 2) {
    revisions.set(fields[i + 1], fields[i] === "D" ? base.out : head);
  }
  const problem = reviewProblem(latest.body, {
    ...target,
    number,
    files: diff.out.match(/^diff --git /gm)?.length ?? 0,
    changed: [...revisions.keys()],
    lineExists: (path, line) => {
      // 削除したファイルの根拠だけは分岐点を参照する。作業ツリーのリンク先は読まない。
      const source = spawnSync("git", ["cat-file", "blob", `${revisions.get(path)}:${path}`], {
        encoding: "utf8",
        maxBuffer: 64 * 1024 * 1024,
      });
      return source.status === 0 && Boolean(source.stdout.split("\n")[line - 1]?.trim());
    },
    configured: Boolean(loadConfig().codeReview),
    codexAvailable: process.platform === "linux" && existsSync("scripts/codex-review.mjs"),
  });
  if (problem) stop(problem);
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

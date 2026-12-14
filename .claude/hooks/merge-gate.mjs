// PreToolUse（Bash）: PR のマージは、最新コミットで手元の確かめ（local-test。node kit/verify.mjs が記録する）と
// エージェントレビュー（agent-review。kit/review-record.mjs が記録する）が合格し、local-test を確かめたときの main が
// 今の main と同じで、審査した PR の差分の指紋が今の差分と同じで、Issue のブランチの PR がその Issue だけを閉じ、本文に
// 自分で決めたこと（## Decisions）を書いているときだけ通す（判定は kit/gate.ts）。
// 合格の後に push すると新しいコミットには記録が無いので止まる。Claude Code が gh api で合格の記録（statuses）に
// 直接書き込むことも止める。
//
// 許す形は、単独で書いた次のコマンドだけ（ほかのコマンドとつなげたもの、ほかのオプションは止める）:
//   gh pr merge <番号> --squash [--delete-branch] --match-head-commit <SHA>
// --match-head-commit は必須。確かめた後に push されたコミットを、GitHub 側でマージさせないため。
// シェルの書き方で文字列照合をすり抜けることは防ぎきれない。GitHub 側の ruleset は使っていない（非公開 × Free プランでは
// 使えない）ので、GitHub の画面からのマージも止められない（docs/dev-process.md「main を守っているものと、その限界」）。
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";

const block = (reason) => {
  console.error(`マージを止めました: ${reason}`);
  process.exit(2);
};
// このフックが落ちたときにコマンドが素通りしないよう、想定外の例外でも止める（終了コード 1 では止まらない）
process.on("uncaughtException", (e) => block(`関門の検査に失敗しました（${e.message}）。`));

const root = process.env.CLAUDE_PROJECT_DIR ?? process.cwd();
const command = JSON.parse(readFileSync(0, "utf8")).tool_input?.command;
if (typeof command !== "string") process.exit(0);
// 引用符やバックスラッシュで語を分けた書き方（g"h" pr mer\ge など）も同じものとして判定する
const plain = command.replace(/["'\\]/g, "");
/** 関門の判定（kit/gate.ts）。読み込めなければ止める */
const gate = () =>
  import("../../kit/gate.ts").catch((e) => block(`関門の判定を読み込めませんでした（${e.message}）。`));

// gh pr merge 以外の経路（API）でのマージと、合格の記録（statuses）への直接の書き込みは認めない（判定は ghApiBlocker）。
// 判定を読み込むのは gh api などに当たるときだけにする（判定のファイルが壊れても、ほかのコマンドは止めない）
if (/\bgh\s+api\b|api\.github\.com/.test(plain)) {
  const reason = (await gate()).ghApiBlocker(command);
  if (reason) block(reason);
}
if (!/\bpr\s+merge\b/.test(plain)) process.exit(0);

// ブランチはマージの後に GitHub が消す（リポジトリの設定）。--delete-branch は、worktree の中では手元の後始末で失敗しうるので案内しない
const FORM = "gh pr merge <番号> --squash --match-head-commit <SHA>";
const tokens = command.trim().split(/\s+/);
if (tokens[0] !== "gh" || tokens[1] !== "pr" || tokens[2] !== "merge") {
  block(`ほかのコマンドとつなげずに、単独で ${FORM} の形で実行してください。`);
}
const target = tokens[3] ?? "";
if (!/^\d+$/.test(target)) block(`PR の番号を最初に書いてください（${FORM}）。`);

let squash = false;
let headCommit = null;
for (let i = 4; i < tokens.length; i++) {
  const t = tokens[i];
  if (t === "--squash" || t === "-s") squash = true;
  else if (t === "--delete-branch" || t === "-d") continue;
  else if (t === "--match-head-commit" && /^[0-9a-f]{7,40}$/.test(tokens[i + 1] ?? "")) headCommit = tokens[++i];
  else block(`「${t}」は使えません。使えるのは ${FORM} だけです。`);
}
if (!squash) block("squash マージ（--squash）だけを使います。");
if (!headCommit) block(`レビューしたコミットを --match-head-commit <SHA> で指定してください（${FORM}）。`);

const view = spawnSync("gh", ["pr", "view", target, "--json", "number,headRefOid,isDraft,headRefName,body,commits"], {
  cwd: root,
  encoding: "utf8",
});
if (view.status !== 0) block(`PR の状態を取得できませんでした（${view.stderr.trim()}）。`);
const pr = JSON.parse(view.stdout);
if (pr.isDraft) block(`#${pr.number} は下書きです。`);

const sha = String(pr.headRefOid);
if (!sha.startsWith(headCommit)) {
  block(
    `#${pr.number} の最新コミット（${sha.slice(0, 7)}）が、レビューしたコミット（${headCommit.slice(0, 7)}）と違います。`,
  );
}

// 手元の確かめ（local-test）と審査（agent-review）の記録。説明に入れた main の SHA と差分の指紋は、status から読む
const { agentReviewBlocker, closesBlocker, decisionsBlocker, localTestBlocker } = await gate();
const { repoName } = await import("../../kit/load-config.mjs").catch((e) =>
  block(`kit/load-config.mjs を読み込めませんでした（${e.message}）。`),
);
const repo = repoName(root);
// Issue のブランチの PR が、その Issue だけを閉じるか（本文と、squash マージのコミットに入るコミットのメッセージ）
const messages = (pr.commits ?? []).map((c) => `${c.messageHeadline ?? ""}\n\n${c.messageBody ?? ""}`);
// 閉じる先が開いているか。このリポジトリの Issue だけ GitHub に聞き、閉じたと確かめられなければ開いているとみなす
const isOpen = (ref) => {
  const [refRepo, number] = ref.split("#");
  if (refRepo !== repo.toLowerCase()) return true;
  const issue = spawnSync("gh", ["issue", "view", number, "--repo", repo, "--json", "state", "--jq", ".state"], {
    cwd: root,
    encoding: "utf8",
  });
  return issue.status !== 0 || issue.stdout.trim() !== "CLOSED";
};
const closesReason = closesBlocker(String(pr.headRefName ?? ""), String(pr.body ?? ""), messages, repo, isOpen);
if (closesReason) block(`#${pr.number}: ${closesReason}`);
const decisionsReason = decisionsBlocker(String(pr.headRefName ?? ""), String(pr.body ?? ""));
if (decisionsReason) block(`#${pr.number}: ${decisionsReason}`);
const status = spawnSync("gh", ["api", `repos/${repo}/commits/${sha}/status`], {
  cwd: root,
  encoding: "utf8",
});
if (status.status !== 0) block(`コミットの状態を取得できませんでした（${status.stderr.trim()}）。`);
const statuses = JSON.parse(status.stdout).statuses ?? [];
/** 記録（context）の state と説明。無ければ undefined */
const recorded = (context) => {
  const s = statuses.find((x) => x.context === context);
  return s && { state: s.state, description: s.description ?? "" };
};
const remoteMain = spawnSync("git", ["ls-remote", "origin", "refs/heads/main"], { cwd: root, encoding: "utf8" });
const mainSha = remoteMain.status === 0 ? remoteMain.stdout.split(/\s/)[0] : "";
if (!/^[0-9a-f]{40}$/.test(mainSha))
  block(`origin の main の SHA を取得できませんでした（${remoteMain.stderr.trim()}）。`);
const localReason = localTestBlocker(recorded("local-test"), mainSha);
if (localReason) block(`#${pr.number} の最新コミット（${sha.slice(0, 7)}）: ${localReason}`);

// 審査したのは PR の差分なので、記録した差分の指紋が、今の main との差分の指紋と同じことを確かめる（main を取り込んだ
// だけなら同じ）。指紋を計算するため、main と PR の最新コミットを手元に取ってくる
spawnSync("git", ["fetch", "-q", "origin", "main", `pull/${pr.number}/head`], { cwd: root });
const { diffFingerprint } = await import("../../kit/review-fingerprint.mjs").catch((e) =>
  block(`差分の指紋の計算を読み込めませんでした（${e.message}）。`),
);
const reviewReason = agentReviewBlocker(recorded("agent-review"), diffFingerprint(mainSha, sha, root));
if (reviewReason) block(`#${pr.number} の最新コミット（${sha.slice(0, 7)}）: ${reviewReason}`);

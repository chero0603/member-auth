// PreToolUse（Bash）: PR のマージは、最新コミットで手元の確かめ（local-test。npm run verify が記録する）と
// エージェントレビュー（agent-review）が合格し、local-test を確かめたときの main が今の main と同じときだけ通す
// （判定は src/verify-gate.ts）。合格の後に push すると新しいコミットには記録が無いので止まる。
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

// gh pr merge 以外の経路（API）でのマージは認めない。手で GraphQL の更新やファイル入力を送ることも止める
if (/\bgh\s+api\b|api\.github\.com/.test(plain)) {
  if (/\/merge\b|mergePullRequest|AutoMerge|\bmutation\b|--input\b|=@/.test(plain)) {
    block("API からのマージや、GraphQL の更新・ファイル入力はできません。必要なら人に頼んでください。");
  }
  // 合格の記録に許可している `gh api repos/…/statuses/*`（.claude/settings.json）の `*` は、パスの `..` や
  // その符号化（`%2e`・`%2f`）で statuses 以外の API（refs など）にも当たる。拒む書き方を数え上げずに、
  // この許可で始まるコマンドは、statuses の後ろが 40 文字の SHA で、その後に空白か終わりが続く形だけを通す
  const STATUSES = "gh api repos/chero0603/member-auth/statuses/";
  for (const s of [command, plain].map((c) => c.trim().replace(/\s+/g, " "))) {
    if (s.startsWith(STATUSES) && !/^[0-9a-f]{40}(\s|$)/.test(s.slice(STATUSES.length))) {
      block(`statuses の API は ${STATUSES}<40 文字の SHA> の形だけを使えます。`);
    }
  }
  // local-test（手元の確かめの合格）は、npm run verify が確かめたあとに、その子プロセスから記録する（このフックを通らない）。
  // Claude Code が確かめずに直接記録すると、関門が確かめたことにしてしまうので止める
  if (/\bstatuses\b/.test(plain) && /local-test/.test(plain)) {
    block("local-test は npm run verify だけが記録します。npm run verify を実行してください。");
  }
}
if (!/\bpr\s+merge\b/.test(plain)) process.exit(0);

const FORM = "gh pr merge <番号> --squash --delete-branch --match-head-commit <SHA>";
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

const view = spawnSync("gh", ["pr", "view", target, "--json", "number,headRefOid,isDraft,statusCheckRollup"], {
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

// 手元の確かめ（npm run verify）の記録。説明に入れた main の SHA は statusCheckRollup に載らないので、status から読む
const { localTestBlocker } = await import("../../src/verify-gate.ts").catch((e) =>
  block(`関門の判定を読み込めませんでした（${e.message}）。`),
);
const status = spawnSync("gh", ["api", `repos/chero0603/member-auth/commits/${sha}/status`], {
  cwd: root,
  encoding: "utf8",
});
if (status.status !== 0) block(`コミットの状態を取得できませんでした（${status.stderr.trim()}）。`);
const local = JSON.parse(status.stdout).statuses?.find((s) => s.context === "local-test");
const remoteMain = spawnSync("git", ["ls-remote", "origin", "refs/heads/main"], { cwd: root, encoding: "utf8" });
const mainSha = remoteMain.status === 0 ? remoteMain.stdout.split(/\s/)[0] : "";
if (!/^[0-9a-f]{40}$/.test(mainSha))
  block(`origin の main の SHA を取得できませんでした（${remoteMain.stderr.trim()}）。`);
const localReason = localTestBlocker(local && { state: local.state, description: local.description ?? "" }, mainSha);
if (localReason) block(`#${pr.number} の最新コミット（${sha.slice(0, 7)}）: ${localReason}`);

const rollup = pr.statusCheckRollup ?? [];
const review = rollup.filter((c) => c.__typename === "StatusContext" && c.context === "agent-review");

if (!review.length || !review.every((c) => c.state === "SUCCESS")) {
  block(
    `#${pr.number} の最新コミット（${sha.slice(0, 7)}）に agent-review の合格がありません。/pr-merge の手順でレビューを通してください。`,
  );
}

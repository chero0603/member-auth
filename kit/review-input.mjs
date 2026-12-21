// 審査役（.claude/agents/reviewer.md）に渡すファイルを書き出し、そのパスを 1 行ずつ出す（/pr-merge が使う）。
// セキュリティの審査（.claude/agents/security-reviewer.md。同じ差分のパスを渡す）が要るか（PR が kit.config.json の
// securityReviewPaths を変えたか）は、標準エラー出力に出す。PR の差分が空なら、何も渡さずに止まる。
// 使い方: node kit/review-input.mjs <PR 番号>                                  … 1 回目: PR の差分と要件
//         node kit/review-input.mjs <PR 番号> <前の SHA> <前の回に止めた指摘のファイル>
//                                                           … 2 回目: 前に審査した SHA からの差分と、前の回に止めた指摘
// 要件は、本文の Closes の Issue（本文と、リポジトリに書き込める人のコメント。外したコメントは数だけを書く）。Dependabot の PR は、PR の本文と依存の更新の観点（と、kit.config.json の
// docs.dependencyReview に書いた、このリポジトリに固有の観点）。
// 前の回に止めた指摘は、/pr-merge が作業ツリーの外の一時の場所に書いたものを、ほかの入力と同じ出力先（git の管理場所の
// agent-review/）に写す（worktree の作業者には、git の管理場所が作業ツリーの外で書けないため）。受け付けるのは名前が
// pr-<番号>-blocking.md のファイルだけ（このコマンドは permissions で許可しているので、Read を拒否したファイルを写させない）。
// 再現テスト（kit.config.json の regressionTests。判定は kit/regression.ts）: バグ修正（fix/）の PR では、はじめに、足した・
// 変えたテストを修正前のコードで流す。落ちなければ、何も書き出さずに止まる。落ちた出力は pr-<番号>-regression.txt に書いて渡す
import { defaultBranch } from "./default-branch.mjs";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { parseKitConfig } from "./config.ts";
import { securityReviewFiles } from "./gate.ts";
import { loadConfig } from "./load-config.mjs";
import { reviewPlan, reviewVerdict } from "./review-adapter.ts";
import { diffFingerprint } from "./review-fingerprint.mjs";
import { runRegression } from "./run-regression.mjs";

const fail = (message) => {
  console.error(message);
  process.exit(1);
};
const run = (command, args) => execFileSync(command, args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });

/** 要件として読む Issue のコメントの書き手（GitHub の author association。リポジトリに書き込める人。#368） */
const REQUIREMENT_AUTHORS = new Set(["OWNER", "MEMBER", "COLLABORATOR"]);

const USAGE = "使い方: node kit/review-input.mjs <PR 番号> [<前に審査した SHA> <前の回に止めた指摘のファイル>]";
const [number, since, noted, ...rest] = process.argv.slice(2);
if (!/^\d+$/.test(number ?? "") || (since !== undefined && !/^[0-9a-f]{7,40}$/.test(since)) || rest.length) fail(USAGE);
if (since !== undefined && noted === undefined) {
  fail(
    `前の回に止めた指摘のファイルを、前の SHA の次に渡してください（審査が書いた指摘を本文のまま書いたもの）。${USAGE}`,
  );
}
// 先に読む（無ければ、ほかの入力を書き出す前に止まる）
let blocking;
if (noted !== undefined) {
  if (basename(noted) !== `pr-${number}-blocking.md`) {
    fail(`前の回に止めた指摘のファイルの名前は pr-${number}-blocking.md にしてください（${noted}）。`);
  }
  try {
    blocking = readFileSync(noted, "utf8");
  } catch (e) {
    fail(`前の回に止めた指摘のファイル（${resolve(noted)}）を読めません（${e.message}）。`);
  }
}

const primary = defaultBranch();
const pr = JSON.parse(run("gh", ["pr", "view", number, "--json", "baseRefName,headRefName,headRefOid,author,body"]));
if (pr.baseRefName !== primary) fail("PR の対象が既定ブランチと違います。");
const branch = run("git", ["branch", "--show-current"]).trim();
if (branch !== pr.headRefName) {
  fail(
    `今のブランチ（${branch}）が PR のブランチ（${pr.headRefName}）ではありません。チェックアウトしてから実行してください。`,
  );
}
// 審査する中身と、合格を記録する PR の最新コミットを一致させる（push し忘れ・取り込み忘れのまま審査しない）
const head = run("git", ["rev-parse", "HEAD"]).trim();
if (head !== pr.headRefOid) {
  fail(
    `手元の HEAD（${head.slice(0, 7)}）が PR の最新コミット（${pr.headRefOid.slice(0, 7)}）と違います。push するか、最新にしてから実行してください。`,
  );
}

if (run("git", ["status", "--porcelain"]).trim()) fail("作業ツリーに未コミットの変更があります。");
const config = loadConfig();
// 差分は 既定ブランチ と分かれたところから。既定ブランチ を手元に取り込んだときは、今の 既定ブランチ との差分になる（gh pr diff と同じ範囲）
run("git", ["fetch", "--quiet", "origin", primary]);
const diff = run("git", ["diff", `origin/${primary}...HEAD`]);
if (!diff.trim())
  fail(`PR の差分が空です（${primary} との違いがありません）。審査する中身が無いので、合格にはできません。`);
const gitDir = resolve(run("git", ["rev-parse", "--git-dir"]).trim());

/** 再現テストを修正前のコードで流した出力。行わないときは null */
const regression = (() => {
  try {
    return runRegression(branch, config.regressionTests, primary);
  } catch (e) {
    return fail(e.message);
  }
})();
if (regression !== null) console.error("再現テスト: 修正前のコードで落ちました");

const dir = join(gitDir, "agent-review");
mkdirSync(dir, { recursive: true });
const paths = [];
const write = (name, text) => {
  const path = join(dir, name);
  writeFileSync(path, text);
  paths.push(path);
};

if (since) {
  write(`pr-${number}-delta.diff`, run("git", ["diff", `${since}..HEAD`]));
  write(`pr-${number}-blocking.md`, blocking);
}
write(`pr-${number}.diff`, diff);
if (regression !== null) write(`pr-${number}-regression.txt`, regression);

if (pr.author.login === "app/dependabot") {
  write(`pr-${number}-body.md`, pr.body);
  paths.push(resolve(".agents/skills/pr-merge/dependency-review.md"));
  const own = config.docs.dependencyReview;
  if (own) paths.push(resolve(own));
} else {
  const issue = /\bCloses #(\d+)/i.exec(pr.body)?.[1];
  if (!issue) fail("PR の本文に Closes #<Issue 番号> がありません。");
  const body = run("gh", ["issue", "view", issue]);
  // 要件にするコメントは、書き手を GitHub の記録（authorAssociation）で絞る。文の形で読むと、本文に見出しを装って書き手を偽れる
  const { comments } = JSON.parse(run("gh", ["issue", "view", issue, "--json", "comments"]));
  const kept = comments.filter((c) => REQUIREMENT_AUTHORS.has(c.authorAssociation));
  const omitted = comments.length - kept.length;
  const text = kept.map(
    (c) => `author:\t${c.author?.login ?? ""}\nassociation:\t${c.authorAssociation.toLowerCase()}\n--\n${c.body}\n--\n`,
  );
  const note = omitted
    ? `（リポジトリに書き込めない人のコメント ${omitted} 件は、要件にしないので外しました）\n\n`
    : "";
  write(`issue-${issue}.md`, `${body}\n## コメント\n\n${note}${text.join("")}`);
}
// セキュリティの審査が要るか。PR の全体（既定ブランチ と分かれたところから）で変えたファイルで決める。名前の変更は、消したファイルと
// 足したファイルの両方として数える（ガードのファイルをほかの場所へ移す変更を見逃さない）
const changed = run("git", ["diff", "--name-only", "--no-renames", `origin/${primary}...HEAD`])
  .split("\n")
  .filter(Boolean);
// 一覧は、審査する PR の kit.config.json だけでなく 既定ブランチのものも合わせる（PR が一覧からパスを消して外れないように）
const mainPaths = (() => {
  try {
    // 既定ブランチ にまだ kit.config.json が無いとき（入れる PR）は、git の誤りの文を出さずに空の一覧にする
    const text = execFileSync("git", ["show", `origin/${primary}:kit.config.json`], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    const parsed = parseKitConfig(JSON.parse(text));
    return "config" in parsed ? parsed.config.securityReviewPaths : [];
  } catch {
    return [];
  }
})();
// 審査役が返した、読んだ差分のファイルの数と比べる（/pr-merge）。数え方を同じにするため、書き出した差分の見出しを数える
const files = diff.match(/^diff --git /gm)?.length ?? 0;
const sensitive = securityReviewFiles(changed, [...new Set([...mainPaths, ...config.securityReviewPaths])]);
console.error(
  sensitive.length
    ? `セキュリティの審査: 要る（差分は ${files} ファイル。${sensitive.slice(0, 3).join("、")}${sensitive.length > 3 ? ` ほか ${sensitive.length - 3} 件` : ""}）`
    : "セキュリティの審査: 要らない",
);
const fingerprint = diffFingerprint(`origin/${primary}`, head);
if (!fingerprint) fail("審査する差分の指紋を作れません。");
const verdict = reviewVerdict({ head, fingerprint, security: sensitive.length > 0 });
console.error("審査は各役を別文脈・読み取り専用で起動。利用できない場合は停止。");
for (const cli of ["claude", "copilot", "codex"]) {
  const plan = reviewPlan(cli, process.platform === "linux" && existsSync("scripts/codex-review.mjs"));
  console.error(`${cli}: ${plan?.agent ?? "停止"} / 正しさの代替（未設定・終了3）: ${plan?.fallback ?? "停止"}`);
}
writeFileSync(join(dir, `pr-${number}-head.txt`), verdict);
console.error(`全審査に合格した場合だけ、審査結果コメントの末尾に次の行を付けてください。\n${verdict}`);
console.log(paths.join("\n"));

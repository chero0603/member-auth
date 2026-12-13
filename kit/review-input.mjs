// 審査役（.claude/agents/reviewer.md）に渡すファイルを書き出し、そのパスを 1 行ずつ出す（/pr-merge が使う）。
// /security-review が要るか（PR が kit.config.json の securityReviewPaths を変えたか）は、標準エラー出力に出す。
// 使い方: node kit/review-input.mjs <PR 番号>                                  … 1 回目: PR の差分と要件
//         node kit/review-input.mjs <PR 番号> <前の SHA> <前の回に止めた指摘のファイル>
//                                                           … 2 回目: 前に審査した SHA からの差分と、前の回に止めた指摘
// 要件は、本文の Closes の Issue（本文とコメント）。Dependabot の PR は、PR の本文と依存の更新の観点（と、kit.config.json の
// docs.dependencyReview に書いた、このリポジトリに固有の観点）。
// 前の回に止めた指摘は、/pr-merge が作業ツリーの外の一時の場所に書いたものを、ほかの入力と同じ出力先（git の管理場所の
// agent-review/）に写す（worktree の作業者には、git の管理場所が作業ツリーの外で書けないため）。受け付けるのは名前が
// pr-<番号>-blocking.md のファイルだけ（このコマンドは permissions で許可しているので、Read を拒否したファイルを写させない）。
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { parseKitConfig } from "./config.ts";
import { securityReviewFiles } from "./gate.ts";
import { loadConfig } from "./load-config.mjs";

const fail = (message) => {
  console.error(message);
  process.exit(1);
};
const run = (command, args) => execFileSync(command, args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });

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

const pr = JSON.parse(run("gh", ["pr", "view", number, "--json", "headRefName,headRefOid,author,body"]));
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

const dir = resolve(run("git", ["rev-parse", "--git-dir"]).trim(), "agent-review");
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
} else {
  // gh pr diff と同じ範囲（main と分かれたところから）。main を手元に取り込んだときは、今の main との差分になる
  run("git", ["fetch", "--quiet", "origin", "main"]);
  write(`pr-${number}.diff`, run("git", ["diff", "origin/main...HEAD"]));
}

if (pr.author.login === "app/dependabot") {
  write(`pr-${number}-body.md`, pr.body);
  paths.push(resolve(".claude/skills/pr-merge/dependency-review.md"));
  const own = loadConfig().docs.dependencyReview;
  if (own) paths.push(resolve(own));
} else {
  const issue = /\bCloses #(\d+)/i.exec(pr.body)?.[1];
  if (!issue) fail("PR の本文に Closes #<Issue 番号> がありません。");
  const body = run("gh", ["issue", "view", issue]);
  const comments = run("gh", ["issue", "view", issue, "--comments"]);
  write(`issue-${issue}.md`, `${body}\n## コメント\n\n${comments}`);
}
// /security-review が要るか。PR の全体（main と分かれたところから）で変えたファイルで決める。名前の変更は、消したファイルと
// 足したファイルの両方として数える（ガードのファイルをほかの場所へ移す変更を見逃さない）
run("git", ["fetch", "--quiet", "origin", "main"]);
const changed = run("git", ["diff", "--name-only", "--no-renames", "origin/main...HEAD"]).split("\n").filter(Boolean);
// 一覧は、審査する PR の kit.config.json だけでなく main のものも合わせる（PR が一覧からパスを消して外れないように）
const mainPaths = (() => {
  try {
    // main にまだ kit.config.json が無いとき（入れる PR）は、git の誤りの文を出さずに空の一覧にする
    const text = execFileSync("git", ["show", "origin/main:kit.config.json"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    const parsed = parseKitConfig(JSON.parse(text));
    return "config" in parsed ? parsed.config.securityReviewPaths : [];
  } catch {
    return [];
  }
})();
const sensitive = securityReviewFiles(changed, [...new Set([...mainPaths, ...loadConfig().securityReviewPaths])]);
console.error(
  sensitive.length
    ? `/security-review: 要る（${sensitive.slice(0, 3).join("、")}${sensitive.length > 3 ? ` ほか ${sensitive.length - 3} 件` : ""}）`
    : "/security-review: 要らない",
);
console.log(paths.join("\n"));

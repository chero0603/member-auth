// 審査役（.claude/agents/reviewer.md）に渡すファイルを書き出し、そのパスを 1 行ずつ出す（/pr-merge が使う）。
// セキュリティの審査（.claude/agents/security-reviewer.md。同じ差分のパスを渡す）が要るか（PR が kit.config.json の
// securityReviewPaths を変えたか）と、変異を当てたか（下）は、標準エラー出力に出す。PR の差分が空なら、何も渡さずに止まる。
// 使い方: node kit/review-input.mjs <PR 番号>                                  … 1 回目: PR の差分と要件
//         node kit/review-input.mjs <PR 番号> <前の SHA> <前の回に止めた指摘のファイル>
//                                                           … 2 回目: 前に審査した SHA からの差分と、前の回に止めた指摘
// 要件は、本文の Closes の Issue（本文とコメント）。Dependabot の PR は、PR の本文と依存の更新の観点（と、kit.config.json の
// docs.dependencyReview に書いた、このリポジトリに固有の観点）。
// 前の回に止めた指摘は、/pr-merge が作業ツリーの外の一時の場所に書いたものを、ほかの入力と同じ出力先（git の管理場所の
// agent-review/）に写す（worktree の作業者には、git の管理場所が作業ツリーの外で書けないため）。受け付けるのは名前が
// pr-<番号>-blocking.md のファイルだけ（このコマンドは permissions で許可しているので、Read を拒否したファイルを写させない）。
// ミューテーションテスト（kit.config.json の mutation。判定は kit/mutation.ts）: 対象のファイルを変えた PR では、ほかの入力を
// 書き出す前に、PR の全体（main と分かれたところから。2 回目も、前の回に生き残った変異が消えたかを見るため）の変えた行だけに
// 変異を当てる。結果（確かめたコミットと、番号を付けた生き残りの一覧）は pr-<番号>-mutants.txt に書き、kit/review-record.mjs が
// 合否に使う（審査役には、生き残りがあるときだけ渡す）。Dependabot の PR では、新しい依存の
// コードを審査と承認の前に手元で動かさないよう当てない。コマンドは作業ツリーのファイルを書き換えることがあるので、前後で
// 作業ツリーが clean かを確かめ、汚れていたら止まる（/pr-merge は、ほかの確かめと審査をこの後に始める）
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { parseKitConfig } from "./config.ts";
import { securityReviewFiles } from "./gate.ts";
import { loadConfig } from "./load-config.mjs";
import { MUTATION_MARKER, mutantsFile, mutantsText, mutationRanges, survivors } from "./mutation.ts";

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

const config = loadConfig();
// 差分は main と分かれたところから。main を手元に取り込んだときは、今の main との差分になる（gh pr diff と同じ範囲）
run("git", ["fetch", "--quiet", "origin", "main"]);
const diff = run("git", ["diff", "origin/main...HEAD"]);
if (!diff.trim()) fail("PR の差分が空です（main との違いがありません）。審査する中身が無いので、合格にはできません。");
const dirtyFiles = () => run("git", ["status", "--porcelain"]).trimEnd();
const gitDir = resolve(run("git", ["rev-parse", "--git-dir"]).trim());

/** 変異を当て、コマンドの標準出力（生き残りを 1 行に 1 つ）を返す。当てないときは理由を出して空 */
function mutate() {
  const skip = (why) => {
    console.error(`変異: 当てません（${why}）`);
    return "";
  };
  const { mutation } = config;
  if (!mutation) return skip("kit.config.json に mutation が無い");
  if (pr.author.login === "app/dependabot") return skip("Dependabot の PR");
  // 行の範囲を読むので、利用者の git の設定（色・外部の差分の道具・パスの書き方）に依らない形で出す
  const lines = run("git", [
    "-c",
    "core.quotePath=false",
    "diff",
    "--unified=0",
    "--no-prefix",
    "--no-color",
    "--no-ext-diff",
    "--no-renames",
    "origin/main...HEAD",
  ]);
  const ranges = mutationRanges(lines, mutation);
  if (!ranges.length) return skip("対象のファイルを変えていない");
  const before = dirtyFiles();
  if (before) {
    fail(
      "変異を当てる前に、作業ツリーに未コミットの変更があります。前の実行が途中で切れたときは、変異を埋め込んだままの" +
        `ファイルが残っているので、git restore で戻してください。ほかの変更は、コミットするか片付けてから実行してください。\n${before}`,
    );
  }
  const [command = "", ...args] = mutation.command.split(/\s+/).filter(Boolean);
  const started = Date.now();
  const marker = join(gitDir, MUTATION_MARKER);
  writeFileSync(marker, String(process.pid));
  const r = spawnSync(command, [...args, ...ranges], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    stdio: ["ignore", "pipe", "inherit"],
  });
  rmSync(marker, { force: true });
  const after = dirtyFiles();
  if (after) {
    fail(
      `変異を当てたあと、作業ツリーが元に戻っていません。変異を埋め込んだままのファイルを git restore などで戻し、git status が空に` +
        `なってから実行し直してください（ほかの確かめと審査は、まだ始めない）。\n${after}`,
    );
  }
  if (r.status !== 0) {
    fail(
      `変異を当てるコマンド（${mutation.command}）が失敗しました。出力を確かめてください。\n${r.stdout ?? ""}${r.error ?? ""}`,
    );
  }
  const files = [...new Set(ranges.map((range) => range.slice(0, range.lastIndexOf(":"))))];
  const seconds = Math.round((Date.now() - started) / 1000);
  console.error(`変異: ${files.join("、")} の ${ranges.length} か所に当てました（${seconds} 秒）`);
  return r.stdout;
}
const mutants = mutantsText(head, mutate(), (text) => createHash("sha256").update(text).digest("hex"));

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
} else {
  write(`pr-${number}.diff`, diff);
}
write(mutantsFile(number), mutants);
if (!survivors(mutants).length) paths.pop(); // 審査役が見るものが無い

if (pr.author.login === "app/dependabot") {
  write(`pr-${number}-body.md`, pr.body);
  paths.push(resolve(".claude/skills/pr-merge/dependency-review.md"));
  const own = config.docs.dependencyReview;
  if (own) paths.push(resolve(own));
} else {
  const issue = /\bCloses #(\d+)/i.exec(pr.body)?.[1];
  if (!issue) fail("PR の本文に Closes #<Issue 番号> がありません。");
  const body = run("gh", ["issue", "view", issue]);
  const comments = run("gh", ["issue", "view", issue, "--comments"]);
  write(`issue-${issue}.md`, `${body}\n## コメント\n\n${comments}`);
}
// セキュリティの審査が要るか。PR の全体（main と分かれたところから）で変えたファイルで決める。名前の変更は、消したファイルと
// 足したファイルの両方として数える（ガードのファイルをほかの場所へ移す変更を見逃さない）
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
// 審査役が返した、読んだ差分のファイルの数と比べる（/pr-merge）。数え方を同じにするため、書き出した差分の見出しを数える
const files = diff.match(/^diff --git /gm)?.length ?? 0;
const sensitive = securityReviewFiles(changed, [...new Set([...mainPaths, ...config.securityReviewPaths])]);
console.error(
  sensitive.length
    ? `セキュリティの審査: 要る（差分は ${files} ファイル。${sensitive.slice(0, 3).join("、")}${sensitive.length > 3 ? ` ほか ${sensitive.length - 3} 件` : ""}）`
    : "セキュリティの審査: 要らない",
);
console.log(paths.join("\n"));

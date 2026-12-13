// PR の審査の前に、変えた行だけに変異を当てる（ミューテーションテスト。kit/review-input.mjs が kit.config.json の mutation の
// コマンドで行う）。対象の選び方と変えた行の範囲の出し方（kit/mutation.ts）と、review-input.mjs がコマンドを動かす条件・
// 渡す範囲・審査役に渡す一覧・作業ツリーの確かめを、一時的な git リポジトリ（GitHub の代わりの bare リポジトリを origin に
// する）と偽の gh・偽のコマンドで確かめる
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { isRecord } from "../kit/config.ts";
import { mutationRanges } from "../kit/mutation.ts";

const INPUT = fileURLToPath(new URL("../kit/review-input.mjs", import.meta.url));
const CONFIG = fileURLToPath(new URL("../kit.config.json", import.meta.url));
const TARGET = { paths: ["src/domain/", "kit/"], extensions: [".ts"] };

/** 1 つのファイルの git diff --unified=0 --no-prefix の出力（hunks は @@ の行から後ろ） */
const fileDiff = (path: string, hunks: string, { added = false, deleted = false } = {}) =>
  [
    `diff --git ${path} ${path}`,
    ...(added ? ["new file mode 100644"] : []),
    ...(deleted ? ["deleted file mode 100644"] : []),
    "index 1111111..2222222",
    `--- ${added ? "/dev/null" : path}`,
    `+++ ${deleted ? "/dev/null" : path}`,
    hunks,
  ].join("\n");

test("範囲は、対象のディレクトリにある対象の拡張子のファイルだけ。ほかのディレクトリと拡張子のファイルは選ばない", () => {
  const diff = [
    fileDiff("src/domain/kana.ts", "@@ -3 +3 @@\n-a\n+b"),
    fileDiff("src/http/form.ts", "@@ -3 +3 @@\n-a\n+b"),
    fileDiff("kit/gate.ts", "@@ -10 +10 @@\n-a\n+b"),
    fileDiff("kit/verify.mjs", "@@ -1 +1 @@\n-a\n+b"),
    fileDiff("kit/types.mts", "@@ -1 +1 @@\n-a\n+b"),
    fileDiff("docs/rules.md", "@@ -1 +1 @@\n-a\n+b"),
    fileDiff("test/kana.test.ts", "@@ -1 +1 @@\n-a\n+b"),
  ].join("\n");
  assert.deepEqual(mutationRanges(diff, TARGET), ["src/domain/kana.ts:3-3", "kit/gate.ts:10-10"]);
  assert.deepEqual(mutationRanges(diff, { paths: ["kit/gate.ts"], extensions: [".ts"] }), ["kit/gate.ts:10-10"]);
  assert.deepEqual(
    mutationRanges(diff, { paths: ["kit/"], extensions: [".mts", ".ts"] }),
    ["kit/gate.ts:10-10", "kit/types.mts:1-1"],
    "拡張子はどれかに当たればよい",
  );
  assert.deepEqual(
    mutationRanges(diff, { paths: ["src/domain"], extensions: [".ts"] }),
    [],
    "/ で終わらなければファイル",
  );
});

test("対象のファイルを変えていなければ、範囲は空（変異を当てない）", () => {
  const diff = [fileDiff("package.json", "@@ -2 +2 @@\n-a\n+b"), fileDiff("src/app.ts", "@@ -2 +2 @@\n-a\n+b")].join(
    "\n",
  );
  assert.deepEqual(mutationRanges(diff, TARGET), []);
  assert.deepEqual(mutationRanges("", TARGET), []);
});

test("範囲は変えた後の行番号で、足した・書き換えた行だけ。消しただけのところと、消したファイルは入れない", () => {
  const lines = (sign: string, n: number) => Array.from({ length: n }, (_, i) => `${sign}${i}`).join("\n");
  const diff = [
    // 12〜13 行目を書き換えて 14 行目を足した。40 行目の後ろの 2 行を消した。60 行目に 1 行足した。
    // 100〜111 行目の 12 行を 13 行に書き換えた（行の数が 2 桁）
    fileDiff(
      "kit/gate.ts",
      `@@ -12,2 +12,3 @@\n-a\n-b\n+A\n+B\n+C\n@@ -41,2 +41,0 @@\n-x\n-y\n@@ -59,0 +60 @@\n+z\n@@ -100,12 +100,13 @@\n${lines("-", 12)}\n${lines("+", 13)}`,
    ),
    fileDiff("kit/new.ts", "@@ -0,0 +1,4 @@\n+1\n+2\n+3\n+4", { added: true }),
    fileDiff("kit/old.ts", "@@ -1,2 +0,0 @@\n-1\n-2", { deleted: true }),
  ].join("\n");
  assert.deepEqual(mutationRanges(diff, TARGET), [
    "kit/gate.ts:12-14",
    "kit/gate.ts:60-60",
    "kit/gate.ts:100-112",
    "kit/new.ts:1-4",
  ]);
});

test("変えた行の中身やファイルの名前が diff の見出しと同じ形（+++ や @@ を含む）でも、見出しと取り違えない", () => {
  const diff = [
    // 前の行の数を省いた区切り（1 行を 3 行に）。中身が見出しの形
    fileDiff(
      "kit/gate.ts",
      "@@ -5 +5,3 @@\n-old\n+++ kit/other.ts\n+@@ -1 +100,9 @@\n+diff --git x x\n@@ -20 +23 @@\n-a\n+b",
    ),
    // 区切りの途中の「\ No newline at end of file」は、- と + の行に数えない
    fileDiff(
      "kit/config.ts",
      "@@ -1 +1,2 @@\n-a\n\\ No newline at end of file\n+b\n+++ kit/other.ts\n@@ -9 +9 @@\n-c\n+d",
    ),
    fileDiff("docs/@@ -1 +9 @@.md", "@@ -1 +1 @@\n-a\n+b"),
  ].join("\n");
  assert.deepEqual(mutationRanges(diff, TARGET), [
    "kit/gate.ts:5-7",
    "kit/gate.ts:23-23",
    "kit/config.ts:1-2",
    "kit/config.ts:9-9",
  ]);
});

/** dir のリポジトリで git を動かす（コミットの名前は仮のもの） */
const git = (dir: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=test", "-c", "user.email=test@example.com", ...args], {
    cwd: dir,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  });

/** dir のリポジトリでファイルを書いてコミットし、その SHA を返す */
function commit(dir: string, files: Record<string, string>) {
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", Object.keys(files).join(" "));
  return git(dir, "rev-parse", "HEAD").trim();
}

/**
 * 偽の変異のコマンド。受け取った引数を標準出力の 1 行目に出し、変異を当てている目印（git の管理場所の kit-mutation.pid に、
 * 起動した kit/review-input.mjs のプロセスの番号）があるかを続け、生き残った変異の一覧の代わりの文を出す。作業ツリーの外
 * （1 つ上）の mode.txt が dirty なら作業ツリーのファイルを書き換えたまま、fail なら失敗の文を出して 1 で終わる
 */
const FAKE_MUTATION = `import { existsSync, readFileSync, writeFileSync } from "node:fs";
console.log("ARGS " + JSON.stringify(process.argv.slice(2)));
const marker = ".git/kit-mutation.pid";
console.log("MARKER " + (existsSync(marker) && readFileSync(marker, "utf8") === String(process.ppid)));
const mode = existsSync("../mode.txt") ? readFileSync("../mode.txt", "utf8") : "";
if (mode === "dirty") writeFileSync("kit/gate.ts", "// 変異を埋め込んだまま\\n");
if (mode === "fail") {
  console.log("初めのテストが失敗した");
  process.exit(1);
}
console.log("[Survived] kit/gate.ts:2:1");
`;

/**
 * 偽の gh（node --require で先に読み込む）。隣の pr.json を gh pr view の答えに、決まった文を gh issue view の答えにし、
 * ほかの gh の呼び出しは失敗にする
 */
const FAKE_GH = `const cp = require("node:child_process");
const fs = require("node:fs");
const { syncBuiltinESMExports } = require("node:module");
const file = require("node:path").join(__dirname, "pr.json");
const real = cp.execFileSync;
cp.execFileSync = (command, args, options) => {
  if (command !== "gh") return real(command, args, options);
  if (args[0] === "pr" && args[1] === "view") return fs.readFileSync(file, "utf8");
  if (args[0] === "issue" && args[1] === "view") return "Issue の本文";
  throw new Error("偽の gh が知らない呼び出し");
};
syncBuiltinESMExports();
`;

/**
 * origin（bare リポジトリ）と、その main から作った PR のブランチ（fix/9-sample）の作業ツリー。kit.config.json は、この
 * リポジトリのものの mutation を、偽のコマンド（リポジトリに入れた fake-mutation.mjs）にしたもの（mutation が null なら
 * mutation を書かない）
 */
function repo(t: { after: (fn: () => void) => void }, mutation: object | null = { ...TARGET }) {
  const base = mkdtempSync(join(tmpdir(), "mutation-"));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const origin = join(base, "origin.git");
  const dir = join(base, "work");
  mkdirSync(dir);
  git(base, "init", "-q", "--bare", "-b", "main", origin);
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "core.autocrlf", "false");
  const config: unknown = JSON.parse(readFileSync(CONFIG, "utf8"));
  assert.ok(isRecord(config));
  const kitConfig: Record<string, unknown> = { ...config };
  delete kitConfig["mutation"];
  if (mutation) kitConfig["mutation"] = { ...mutation, command: "node fake-mutation.mjs" };
  commit(dir, {
    "kit.config.json": JSON.stringify(kitConfig),
    "fake-mutation.mjs": FAKE_MUTATION,
    "kit/gate.ts": "export const a = 1;\nexport const b = 2;\nexport const c = 3;\n",
    "docs/a.md": "文書\n",
  });
  git(dir, "remote", "add", "origin", origin);
  git(dir, "push", "-q", "origin", "main");
  git(dir, "switch", "-q", "-c", "fix/9-sample");
  return { base, dir };
}

/**
 * dir で kit/review-input.mjs を args で実行する（gh pr view の答えは、HEAD を最新のコミットにした author の PR。mode は
 * 偽の変異のコマンドの動き）
 */
function reviewInput(base: string, dir: string, args: string[], { author = "someone", mode = "" } = {}) {
  writeFileSync(join(base, "mode.txt"), mode);
  const fake = mkdtempSync(join(base, "gh-"));
  writeFileSync(join(fake, "gh.cjs"), FAKE_GH);
  const head = git(dir, "rev-parse", "HEAD").trim();
  const pr = { headRefName: "fix/9-sample", headRefOid: head, author: { login: author }, body: "Closes #9" };
  writeFileSync(join(fake, "pr.json"), JSON.stringify(pr));
  const r = spawnSync("node", ["--require", join(fake, "gh.cjs"), INPUT, ...args], {
    cwd: dir,
    encoding: "utf8",
  });
  const paths = r.stdout.trim().split("\n").filter(Boolean);
  const mutants = paths.find((p) => p.endsWith("pr-9-mutants.txt"));
  return { ...r, paths, mutants: mutants ? readFileSync(mutants, "utf8") : null };
}

test("審査の入力: 対象のファイルを変えた PR では、変えた行の範囲を引数にコマンドを動かし、出力を審査役に渡すファイルに入れる", (t) => {
  const { base, dir } = repo(t);
  commit(dir, {
    "kit/gate.ts": "export const a = 1;\nexport const b = 20;\nexport const c = 3;\nexport const d = 4;\n",
    "docs/a.md": "文書を直した\n",
  });
  const r = reviewInput(base, dir, ["9"]);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(r.mutants, `生き残った変異の一覧のファイルを渡す: ${r.stdout}`);
  assert.match(
    r.mutants,
    /^ARGS \["kit\/gate\.ts:2-2","kit\/gate\.ts:4-4"\]$/m,
    "変えた行だけを、対象のファイルだけ渡す",
  );
  assert.match(r.mutants, /\[Survived\] kit\/gate\.ts:2:1/, "コマンドの出力をそのまま入れる");
  assert.match(r.stderr, /変異: kit\/gate\.ts の 2 か所に当てました/);
  assert.match(r.mutants, /^MARKER true$/m, "当てているあいだは目印を置く（Stop フックが検査しない）");
  assert.ok(!existsSync(join(dir, ".git", "kit-mutation.pid")), "終わったら目印を消す");
  assert.equal(git(dir, "status", "--porcelain"), "", "作業ツリーは clean のまま");
});

test("審査の入力: 対象のファイルを変えていない PR・Dependabot の PR・mutation を書いていないプロジェクトでは、コマンドを動かさない", (t) => {
  const { base, dir } = repo(t);
  commit(dir, { "docs/a.md": "文書だけを直した\n", "kit/verify.mjs": "// 対象の拡張子でない\n" });
  const docs = reviewInput(base, dir, ["9"]);
  assert.equal(docs.status, 0, docs.stderr);
  assert.equal(docs.mutants, null, docs.stdout);
  assert.match(docs.stderr, /変異: 当てません（対象のファイルを変えていない）/);

  // Dependabot の PR は、新しい依存のコードを、審査と承認の前に手元で動かさない（対象のファイルを変えていても動かさない）
  commit(dir, { "kit/gate.ts": "export const a = 10;\n" });
  const bot = reviewInput(base, dir, ["9"], { author: "app/dependabot" });
  assert.equal(bot.status, 0, bot.stderr);
  assert.equal(bot.mutants, null, bot.stdout);
  assert.match(bot.stderr, /変異: 当てません（Dependabot の PR）/);

  const none = repo(t, null);
  commit(none.dir, { "kit/gate.ts": "export const a = 10;\n" });
  const r = reviewInput(none.base, none.dir, ["9"]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.mutants, null, r.stdout);
  assert.match(r.stderr, /変異: 当てません（kit\.config\.json に mutation が無い）/);
});

test("審査の入力: 2 回目も、PR の全体（main と分かれたところから）の変えた行に当てる（前の回に生き残った変異が消えたかを見る）", (t) => {
  const { base, dir } = repo(t);
  const reviewed = commit(dir, { "kit/gate.ts": "export const a = 10;\nexport const b = 2;\nexport const c = 3;\n" });
  commit(dir, { "kit/gate.ts": "export const a = 10;\nexport const b = 2;\nexport const c = 30;\n" });
  const noted = join(base, "pr-9-blocking.md");
  writeFileSync(noted, "## 止める指摘\n\n- kit/gate.ts:1 生き残った変異\n");
  const r = reviewInput(base, dir, ["9", reviewed, noted]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.mutants ?? "", /^ARGS \["kit\/gate\.ts:1-1","kit\/gate\.ts:3-3"\]$/m, r.stdout);
});

test("審査の入力: 作業ツリーが clean でなければ、コマンドを動かさずに止まる。コマンドの後に元に戻っていないときと、コマンドが失敗したときも止まる", (t) => {
  const { base, dir } = repo(t);
  commit(dir, { "kit/gate.ts": "export const a = 10;\n" });
  writeFileSync(join(dir, "docs/a.md"), "まだコミットしていない変更\n");
  const before = reviewInput(base, dir, ["9"]);
  assert.equal(before.status, 1);
  assert.match(before.stderr, /変異を当てる前に、作業ツリーに未コミットの変更があります/);
  assert.match(before.stderr, /前の実行が途中で切れたときは[^\n]*git restore/, "途中で切れたときの戻し方を示す");
  assert.doesNotMatch(before.stdout, /ARGS/, "コマンドを動かさない");
  git(dir, "checkout", "-q", "--", "docs/a.md");

  const after = reviewInput(base, dir, ["9"], { mode: "dirty" });
  assert.equal(after.status, 1);
  assert.match(after.stderr, /変異を当てたあと、作業ツリーが元に戻っていません[^\n]*\n(?:.*\n)*?.*kit\/gate\.ts/);
  assert.equal(after.mutants, null, "一覧を渡さない");
  git(dir, "checkout", "-q", "--", "kit/gate.ts");

  const failed = reviewInput(base, dir, ["9"], { mode: "fail" });
  assert.equal(failed.status, 1);
  assert.match(failed.stderr, /変異を当てるコマンド（node fake-mutation\.mjs）が失敗しました/);
  assert.match(failed.stderr, /初めのテストが失敗した/, "コマンドの出力を見せる");
  assert.equal(failed.mutants, null);
  assert.ok(!existsSync(join(dir, ".git", "kit-mutation.pid")), "失敗しても目印を消す");
  assert.ok(!existsSync(join(dir, ".git", "agent-review", "pr-9.diff")), "ほかの入力も書き出さない");
});

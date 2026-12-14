// PR の審査の前に、変えた行だけに変異を当てる（ミューテーションテスト。kit/review-input.mjs が kit.config.json の mutation の
// コマンドで行う）。対象の選び方と変えた行の範囲の出し方（kit/mutation.ts）と、review-input.mjs がコマンドを動かす条件・
// 渡す範囲・審査役に渡す一覧・作業ツリーの確かめを、一時的な git リポジトリ（GitHub の代わりの bare リポジトリを origin に
// する）と偽の gh・偽のコマンドで確かめる
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { isRecord, parseKitConfig } from "../kit/config.ts";
import { mutationBlocker, mutationRanges, mutantsText, survivors, wholeRanges } from "../kit/mutation.ts";

const INPUT = fileURLToPath(new URL("../kit/review-input.mjs", import.meta.url));
const RECORD = fileURLToPath(new URL("../kit/review-record.mjs", import.meta.url));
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

test("このリポジトリの設定では、src/usecases/ の変えた行も対象になる", () => {
  const parsed = parseKitConfig(JSON.parse(readFileSync(CONFIG, "utf8")));
  assert.ok("config" in parsed && parsed.config.mutation);
  const diff = ["src/usecases/send-code.ts", "src/domain/kana.ts", "src/http/form.ts"]
    .map((path) => fileDiff(path, "@@ -3 +3 @@\n-a\n+b"))
    .join("\n");
  assert.deepEqual(mutationRanges(diff, parsed.config.mutation), [
    "src/usecases/send-code.ts:3-3",
    "src/domain/kana.ts:3-3",
  ]);
});

test("全体に当てるときの範囲は、対象のファイルの始めから終わりまで。対象でないファイルは読まない", () => {
  const text: Record<string, string> = { "kit/gate.ts": "a\nb\nc", "src/domain/kana.ts": "a" };
  const ranges = wholeRanges(
    ["kit/gate.ts", "kit/verify.mjs", "src/app.ts", "src/domain/kana.ts"],
    TARGET,
    (file) => text[file] ?? assert.fail(`${file} は対象でない`),
  );
  assert.deepEqual(ranges, ["kit/gate.ts:1-3", "src/domain/kana.ts:1-1"]);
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
 * （1 つ上）の mode.txt が none なら何も出さず（生き残りが無い）、dirty なら作業ツリーのファイルを書き換えたまま、fail なら失敗の文を出して 1 で終わる
 */
const FAKE_MUTATION = `import { existsSync, readFileSync, writeFileSync } from "node:fs";
const mode = existsSync("../mode.txt") ? readFileSync("../mode.txt", "utf8") : "";
if (mode !== "none") console.log("ARGS " + JSON.stringify(process.argv.slice(2)));
const marker = ".git/kit-mutation.pid";
if (mode !== "none") console.log("MARKER " + (existsSync(marker) && readFileSync(marker, "utf8") === String(process.ppid)));
if (mode === "dirty") writeFileSync("kit/gate.ts", "// 変異を埋め込んだまま\\n");
if (mode === "fail") {
  console.log("初めのテストが失敗した");
  process.exit(1);
}
if (mode !== "none") console.log("\\nkit/gate.ts:2:1 a → b");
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
  delete kitConfig["regressionTests"];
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
    /^M-[0-9a-f]{8} ARGS \["kit\/gate\.ts:2-2","kit\/gate\.ts:4-4"\]$/m,
    "変えた行だけを、対象のファイルだけ渡す",
  );
  assert.match(r.mutants, /^M-[0-9a-f]{8} kit\/gate\.ts:2:1 a → b$/m, "生き残りの 1 行ごとに番号を付ける");
  assert.match(r.stderr, /変異: kit\/gate\.ts の 2 か所に当てました/);
  assert.match(r.mutants, /^M-[0-9a-f]{8} MARKER true$/m, "当てているあいだは目印を置く（Stop フックが検査しない）");
  assert.ok(!existsSync(join(dir, ".git", "kit-mutation.pid")), "終わったら目印を消す");
  assert.equal(git(dir, "status", "--porcelain"), "", "作業ツリーは clean のまま");
});

test("審査の入力: バグ修正（fix/）の PR では、再現テストが修正前のコードで落ちた出力を審査役に渡し、落ちなければ何も渡さずに止まる", (t) => {
  const { base, dir } = repo(t);
  const config: unknown = JSON.parse(readFileSync(join(dir, "kit.config.json"), "utf8"));
  assert.ok(isRecord(config));
  const regressionTests = [{ paths: ["test/"], extensions: [".mjs"], command: "node" }];
  const reproduces = (text: string) => `import { readFileSync } from "node:fs";
if (!readFileSync("kit/gate.ts", "utf8").includes(${JSON.stringify(text)})) {
  console.log("バグの症状");
  process.exit(1);
}
`;
  commit(dir, {
    "kit.config.json": JSON.stringify({ ...config, regressionTests }),
    "kit/gate.ts": "export const a = 10;\nexport const b = 2;\nexport const c = 3;\n",
    "test/a.mjs": reproduces("a = 10"),
  });
  const r = reviewInput(base, dir, ["9"]);
  assert.equal(r.status, 0, r.stderr);
  const output = r.paths.find((p) => p.endsWith("pr-9-regression.txt"));
  assert.ok(output, r.stdout);
  assert.match(readFileSync(output, "utf8"), /^\$ node test\/a\.mjs（修正前のコード。終了コード 1）\nバグの症状\n/);

  commit(dir, { "test/a.mjs": reproduces("b = 2") });
  const passed = reviewInput(base, dir, ["9"]);
  assert.deepEqual([passed.status, passed.stdout], [1, ""]);
  assert.match(passed.stderr, /修正前のコードでも通りました/);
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
  assert.match(r.mutants ?? "", /^M-[0-9a-f]{8} ARGS \["kit\/gate\.ts:1-1","kit\/gate\.ts:3-3"\]$/m, r.stdout);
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

test("審査の入力: 生き残りが無ければ、審査役に渡さず、確かめたコミットだけを残す（合格の記録が使う）", (t) => {
  const { base, dir } = repo(t);
  const head = commit(dir, { "kit/gate.ts": "export const a = 10;\n" });
  const r = reviewInput(base, dir, ["9"], { mode: "none" });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.mutants, null, r.stdout);
  const text = readFileSync(join(dir, ".git", "agent-review", "pr-9-mutants.txt"), "utf8");
  assert.equal(text, `確かめたコミット: ${head}\n`);
});

const HEAD = "a".repeat(40);
const hash = (text: string) => createHash("sha256").update(text).digest("hex");
const mutantsOf = (head: string, output: string) => mutantsText(head, output, hash);

test("合否: 生き残った変異のすべてに、番号と理由を書いた「許容」の行があるときだけ通す", () => {
  const text = mutantsOf(HEAD, "a.py:1:2 x → y\n\n  b.py:3:4 p → q\n");
  const ids = survivors(text).map((line) => line.split(" ")[0] ?? "");
  assert.deepEqual(
    survivors(text).map((line) => line.replace(/^M-[0-9a-f]{8} /, "")),
    ["a.py:1:2 x → y", "b.py:3:4 p → q"],
  );
  assert.equal(new Set(ids).size, 2);
  const [a = "", b = ""] = ids;
  assert.equal(mutationBlocker(text, HEAD, [`## 審査の結果\n\n- 許容 ${a}: 振る舞いが同じ\n- 許容 ${b}: 同じ`]), null);
  assert.equal(
    mutationBlocker(text, HEAD, [`許容 ${a}: 振る舞いが同じ`, `許容 ${b}: 同じ`]),
    null,
    "コメントを分けてもよい",
  );
  for (const [name, comments] of [
    ["コメントが無い", []],
    ["理由が空", [`- 許容 ${a}: 同じ\n- 許容 ${b}: \n- ほか`]],
    ["止める指摘として挙げただけ", [`- 許容 ${a}: 同じ\n- 止める ${b}: テストが無い`]],
    [
      "前のコミットの番号",
      [`- 許容 ${a}: 同じ`, `許容 ${survivors(mutantsOf("b".repeat(40), "b.py:3:4 p → q"))[0]?.split(" ")[0]}: 同じ`],
    ],
  ] as const) {
    const reason = mutationBlocker(text, HEAD, [...comments]) ?? "";
    assert.match(reason, /生き残った変異があります/, name);
    assert.ok(reason.includes("b.py:3:4 p → q"), name);
    assert.equal(reason.includes("a.py:1:2"), !comments.length, `${name}: 理由のあるものは挙げない`);
  }
});

test("合否: 同じコミットで実行し直して生き残りの顔ぶれが変わっても、別の変異に書いた理由では通さない", () => {
  const first = survivors(mutantsOf(HEAD, "a.py:1:2 x → y\nb.py:3:4 p → q"));
  const again = mutantsOf(HEAD, "b.py:3:4 p → q");
  assert.match(mutationBlocker(again, HEAD, [`許容 ${first[0]?.split(" ")[0]}: 同じ`]) ?? "", /b\.py:3:4 p → q/);
  assert.equal(mutationBlocker(again, HEAD, [`許容 ${first[1]?.split(" ")[0]}: 同じ`]), null, "同じ変異の理由は使える");
});

test("合否: : の後に空白が無くても理由を読み、文の途中の「許容 M-…」は理由に数えず、残りを 1 行ずつ挙げる", () => {
  const text = mutantsOf(HEAD, Array.from({ length: 12 }, (_, i) => `a.py:${i + 1}:1 x → y`).join("\n"));
  const lines = survivors(text);
  const excuse = lines.map((line) => `- 許容 ${line.split(" ")[0]}:同じ`);
  assert.equal(mutationBlocker(text, HEAD, [excuse.join("\n")]), null);
  const inSentence = `テストの穴なので、許容 ${lines[0]?.split(" ")[0]}: とはしない`;
  const reason = mutationBlocker(text, HEAD, [[inSentence, ...excuse.slice(1, 11)].join("\n")]) ?? "";
  assert.deepEqual(reason.split("\n").slice(1), [lines[0], lines[11]]);
});

test("合否: 生き残りが無ければ通し、今のコミットで確かめていなければ（結果が無い、前のコミットの結果）止める", () => {
  assert.equal(mutationBlocker(mutantsOf(HEAD, "\n"), HEAD, []), null);
  for (const text of [null, "", mutantsOf("b".repeat(40), "")]) {
    assert.match(mutationBlocker(text, HEAD, []) ?? "", /今のコミットの変異を確かめていません/);
  }
});

/** 偽の gh（kit/review-record.mjs 用）。PR は隣の pr.json、記録した合格は隣の posted.txt に書く */
const FAKE_RECORD_GH = `const cp = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const { syncBuiltinESMExports } = require("node:module");
const real = cp.spawnSync;
cp.spawnSync = (command, args, options) => {
  if (command !== "gh") return real(command, args, options);
  const ok = (stdout) => ({ status: 0, stdout, stderr: "" });
  if (args[0] === "pr") return ok(fs.readFileSync(path.join(__dirname, "pr.json"), "utf8"));
  if (args[0] === "repo") return ok("o/r");
  if (args[1].includes("/commits/")) {
    const description = fs.readFileSync(path.join(__dirname, "posted.txt"), "utf8");
    return ok(JSON.stringify({ statuses: [{ context: "agent-review", state: "success", description }] }));
  }
  fs.writeFileSync(path.join(__dirname, "posted.txt"), args.at(-1).replace("description=", ""));
  return ok("");
};
syncBuiltinESMExports();
`;

/** dir で kit/review-record.mjs を実行する。comments は PR のコメント。posted は、合格を記録したか */
function record(base: string, dir: string, comments: object[] = [], args: string[] = []) {
  const posted = join(base, "posted.txt");
  if (!args.length) rmSync(posted, { force: true });
  writeFileSync(join(base, "record-gh.cjs"), FAKE_RECORD_GH);
  const headRefOid = git(dir, "rev-parse", "HEAD").trim();
  writeFileSync(join(base, "pr.json"), JSON.stringify({ headRefName: "fix/9-sample", headRefOid, comments }));
  const r = spawnSync("node", ["--require", join(base, "record-gh.cjs"), RECORD, "9", ...args], {
    cwd: dir,
    encoding: "utf8",
  });
  return { ...r, posted: existsSync(posted) };
}

test("合格の記録: 生き残った変異に理由が無いか、今のコミットで確かめていなければ、記録せずに止まる", (t) => {
  const { base, dir } = repo(t);
  const first = commit(dir, { "kit/gate.ts": "export const a = 10;\n" });
  const unchecked = record(base, dir);
  assert.equal(unchecked.status, 1);
  assert.match(unchecked.stderr, /今のコミットの変異を確かめていません/);
  assert.ok(!unchecked.posted);

  const { mutants } = reviewInput(base, dir, ["9"]);
  const body = survivors(mutants ?? "")
    .map((line) => `- 許容 ${line.split(" ")[0]}: 振る舞いが同じ`)
    .join("\n");
  const bare = record(base, dir);
  assert.equal(bare.status, 1);
  assert.match(bare.stderr, /生き残った変異があります[^]*kit\/gate\.ts:2:1 a → b/);
  assert.ok(!bare.posted);
  const stranger = record(base, dir, [{ body, viewerDidAuthor: false }]);
  assert.equal(stranger.status, 1, "ほかの人のコメントは理由に数えない");
  assert.ok(!stranger.posted);

  const excused = record(base, dir, [{ body, viewerDidAuthor: true }]);
  assert.equal(excused.status, 0, excused.stderr);
  assert.ok(excused.posted);

  // PR の差分が同じまま進んだコミットへの引き継ぎでは、確かめ直さない
  git(dir, "commit", "-q", "--allow-empty", "-m", "差分は同じ");
  const carried = record(base, dir, [], ["--carry", first]);
  assert.equal(carried.status, 0, carried.stderr);
  // 引き継ぎでなければ、前のコミットの結果では通さない
  assert.match(record(base, dir, [{ body, viewerDidAuthor: true }]).stderr, /今のコミットの変異を確かめていません/);
});

test("合格の記録: mutation を書いていないプロジェクトでは、変異の確かめを求めない", (t) => {
  const { base, dir } = repo(t, null);
  commit(dir, { "kit/gate.ts": "export const a = 10;\n" });
  const r = record(base, dir);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(r.posted);
});

test("Node のコマンド: 生き残った変異（テストが当たらないものを含む）だけを 1 行に 1 つ出し、無ければ何も出さず、道具が失敗したら失敗する", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "mutate-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, "a.ts"), "const a = 1 < 2;\nif (a) {\n  b();\n}\n");
  // ミューテーションテストの道具だけを、決まった結果を返す偽物に替える
  writeFileSync(
    join(dir, "fake.mjs"),
    `import { readFileSync } from "node:fs";
export class Stryker {
  constructor({ mutate }) { this.mutate = mutate; }
  async runMutationTest() {
    if (this.mutate.join() !== "a.ts:1-4") throw new Error("範囲が違う");
    return JSON.parse(readFileSync("results.json", "utf8"));
  }
}`,
  );
  writeFileSync(
    join(dir, "hook.cjs"),
    `const { pathToFileURL } = require("node:url");
require("node:module").registerHooks({
  resolve: (name, context, next) =>
    name.startsWith("@stryker") ? { url: pathToFileURL(__dirname + "/fake.mjs").href, shortCircuit: true } : next(name, context),
});`,
  );
  const at = (line: number, column: number, endLine: number, endColumn: number) => ({
    fileName: join(realpathSync(dir), "a.ts"),
    location: { start: { line, column }, end: { line: endLine, column: endColumn } },
  });
  const script = fileURLToPath(new URL("../kit/node/mutate.mjs", import.meta.url));
  const run = (results: object[], range = "a.ts:1-4") => {
    writeFileSync(join(dir, "results.json"), JSON.stringify(results));
    return spawnSync("node", ["--require", join(dir, "hook.cjs"), script, range], { cwd: dir, encoding: "utf8" });
  };
  const caught = ["Killed", "Timeout"].map((status) => ({ ...at(1, 11, 1, 16), replacement: "true", status }));
  const r = run([
    ...caught,
    { ...at(1, 11, 1, 16), replacement: "1 <= 2", status: "Survived" },
    { ...at(2, 8, 4, 2), replacement: "{\n}", status: "NoCoverage" },
  ]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, "a.ts:1:11 1 < 2 → 1 <= 2\na.ts:2:8 { b(); } → { }\n");
  const none = run(caught);
  assert.deepEqual([none.status, none.stdout], [0, ""], none.stderr);
  assert.notEqual(run([], "b.ts:1-1").status, 0);
});

test("Node のコマンド: ファイルごとに、それを直接 import しているテストを小さいものから 1 つずつ先に流し、どれも通ったときだけ単体テストをすべて流す", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "mutate-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const files = {
    "test/a.test.ts": 'import { a } from "../src/a.ts"; // ほかより大きい',
    "test/b.test.ts": 'import { a } from "../src/a.ts";',
    "test/other.test.ts": 'import { a } from "../other/src/a.ts";',
    "fake.mjs": `export class Stryker {
  constructor({ mutate, commandRunner }) { console.log(mutate.join(), commandRunner.command); }
  async runMutationTest() { return []; }
}`,
    "hook.cjs": `const { pathToFileURL } = require("node:url");
require("node:module").registerHooks({
  resolve: (name, context, next) =>
    name.startsWith("@stryker") ? { url: pathToFileURL(__dirname + "/fake.mjs").href, shortCircuit: true } : next(name, context),
});`,
  };
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
  const script = fileURLToPath(new URL("../kit/node/mutate.mjs", import.meta.url));
  const args = ["--require", join(dir, "hook.cjs"), script, "src/a.ts:1-2", "src/b.ts:3-3", "src/a.ts:5-5"];
  const r = spawnSync("node", args, { cwd: dir, encoding: "utf8" });
  assert.equal(
    r.stdout,
    [
      'src/a.ts:1-2,src/a.ts:5-5 node --test "test/b.test.ts" && node --test "test/a.test.ts" && node --test "test/**/*.test.ts"',
      'src/b.ts:3-3 node --test "test/**/*.test.ts"',
      "",
    ].join("\n"),
    r.stderr,
  );
});

// PR の審査の前に、変えた行だけに変異を当てる（ミューテーションテスト。kit/review-input.mjs が kit.config.json の mutation の
// コマンドで行う）。対象の選び方と変えた行の範囲の出し方（kit/mutation.ts）と、review-input.mjs がコマンドを動かす条件・
// 渡す範囲・審査役に渡す一覧・作業ツリーの確かめを、一時的な git リポジトリ（GitHub の代わりの bare リポジトリを origin に
// する）と偽の gh・偽のコマンドで確かめる
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { isRecord, parseKitConfig } from "../kit/config.ts";
import {
  allowedTemplate,
  checkSurvivors,
  mutationBlocker,
  mutationRanges,
  mutantsText,
  parseAllowed,
  wholeRanges,
} from "../kit/mutation.ts";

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

test("除くと書いたファイルとディレクトリは、対象のディレクトリにあっても選ばない", () => {
  const files = ["src/a.ts", "src/views/b.ts", "src/views/c/d.ts", "src/views.ts", "src/e.ts"];
  const diff = files.map((path) => fileDiff(path, "@@ -3 +3 @@\n-a\n+b")).join("\n");
  const target = { paths: ["src/"], extensions: [".ts"], exclude: ["src/views/", "src/e.ts"] };
  assert.deepEqual(mutationRanges(diff, target), ["src/a.ts:3-3", "src/views.ts:3-3"]);
});

test("このリポジトリの設定では、src/ の直下と src/http/・src/infra/・src/usecases/ などの変えた行が対象になり、画面の HTML・CSS は対象にならない", () => {
  const parsed = parseKitConfig(JSON.parse(readFileSync(CONFIG, "utf8")));
  assert.ok("config" in parsed && parsed.config.mutation);
  const targets = [
    "src/app.ts",
    "src/config.ts",
    "src/domain/kana.ts",
    "src/http/fields.ts",
    "src/http/session.ts",
    "src/infra/db/users.ts",
    "src/infra/mail.ts",
    "src/usecases/send-code.ts",
    "kit/gate.ts",
  ];
  const diff = [...targets, "src/http/views/layout.ts", "src/http/views/css.ts", "src/client/form.client.js"]
    .map((path) => fileDiff(path, "@@ -3 +3 @@\n-a\n+b"))
    .join("\n");
  assert.deepEqual(
    mutationRanges(diff, parsed.config.mutation),
    targets.map((path) => `${path}:3-3`),
  );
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
 * （1 つ上）の mode.txt が none なら何も出さず（生き残りが無い）、one なら生き残りの 1 行だけを出し、dirty なら作業ツリーのファイルを書き換えたまま、fail なら失敗の文を出して 1 で終わる
 */
const FAKE_MUTATION = `import { existsSync, readFileSync, writeFileSync } from "node:fs";
const mode = existsSync("../mode.txt") ? readFileSync("../mode.txt", "utf8") : "";
if (mode !== "none" && mode !== "one") console.log("ARGS " + JSON.stringify(process.argv.slice(2)));
const marker = ".git/kit-mutation.pid";
if (mode !== "none" && mode !== "one") console.log("MARKER " + (existsSync(marker) && readFileSync(marker, "utf8") === String(process.ppid)));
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
 * 偽の変異のコマンドの動き）。mutants は、変異を確かめた結果のファイルの中身（書かなければ null）
 */
function reviewInput(base: string, dir: string, args: string[], { author = "someone", mode = "" } = {}) {
  writeFileSync(join(base, "mode.txt"), mode);
  const fake = mkdtempSync(join(base, "gh-"));
  writeFileSync(join(fake, "gh.cjs"), FAKE_GH);
  const head = git(dir, "rev-parse", "HEAD").trim();
  const pr = { headRefName: "fix/9-sample", headRefOid: head, author: { login: author }, body: "Closes #9" };
  writeFileSync(join(fake, "pr.json"), JSON.stringify(pr));
  const result = join(dir, ".git", "agent-review", "pr-9-mutants.txt");
  rmSync(result, { force: true });
  const r = spawnSync("node", ["--require", join(fake, "gh.cjs"), INPUT, ...args], {
    cwd: dir,
    encoding: "utf8",
  });
  const paths = r.stdout.trim().split("\n").filter(Boolean);
  return { ...r, paths, mutants: existsSync(result) ? readFileSync(result, "utf8") : null };
}

test("審査の入力: 対象のファイルを変えた PR では、変えた行の範囲を引数にコマンドを動かし、記録に無い生き残りがあれば、一覧を残して止まる", (t) => {
  const { base, dir } = repo(t);
  commit(dir, {
    "kit/gate.ts": "export const a = 1;\nexport const b = 20;\nexport const c = 3;\nexport const d = 4;\n",
    "docs/a.md": "文書を直した\n",
  });
  const r = reviewInput(base, dir, ["9"]);
  assert.deepEqual([r.status, r.stdout], [1, ""], "審査に進ませない");
  assert.ok(r.mutants, "結果のファイルを残す");
  assert.match(
    r.mutants,
    /^ARGS \["kit\/gate\.ts:2-2","kit\/gate\.ts:4-4"\]$/m,
    "変えた行だけを、対象のファイルだけ渡す",
  );
  assert.match(r.mutants, /^kit\/gate\.ts:2:1 a → b$/m);
  assert.match(r.stderr, /生き残った変異[^]*kit\/gate\.ts:2:1 a → b/);
  assert.match(
    r.stderr,
    /^\{"file":"kit\/gate\.ts","code":"export const b = 20;","nth":"1\/1","at":1,"change":"a → b","reason":""\}$/m,
    "記録に足すときの形を示す",
  );
  assert.match(r.stderr, /変異: kit\/gate\.ts の 2 か所に当てました/);
  assert.match(r.mutants, /^MARKER true$/m, "当てているあいだは目印を置く（Stop フックが検査しない）");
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
  const r = reviewInput(base, dir, ["9"], { mode: "none" });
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
  assert.equal(docs.mutants, `確かめたコミット: ${git(dir, "rev-parse", "HEAD")}`);
  assert.match(docs.stderr, /変異: 当てません（対象のファイルを変えていない）/);

  // Dependabot の PR は、新しい依存のコードを、審査と承認の前に手元で動かさない（対象のファイルを変えていても動かさない）
  commit(dir, { "kit/gate.ts": "export const a = 10;\n" });
  const bot = reviewInput(base, dir, ["9"], { author: "app/dependabot" });
  assert.equal(bot.status, 0, bot.stderr);
  assert.equal(bot.mutants, `確かめたコミット: ${git(dir, "rev-parse", "HEAD")}`);
  assert.match(bot.stderr, /変異: 当てません（Dependabot の PR）/);

  const none = repo(t, null);
  commit(none.dir, { "kit/gate.ts": "export const a = 10;\n" });
  const r = reviewInput(none.base, none.dir, ["9"]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.mutants, `確かめたコミット: ${git(none.dir, "rev-parse", "HEAD")}`);
  assert.match(r.stderr, /変異: 当てません（kit\.config\.json に mutation が無い）/);
});

test("審査の入力: 2 回目も、PR の全体（main と分かれたところから）の変えた行に当てる（前の回に生き残った変異が消えたかを見る）", (t) => {
  const { base, dir } = repo(t);
  const reviewed = commit(dir, { "kit/gate.ts": "export const a = 10;\nexport const b = 2;\nexport const c = 3;\n" });
  commit(dir, { "kit/gate.ts": "export const a = 10;\nexport const b = 2;\nexport const c = 30;\n" });
  const noted = join(base, "pr-9-blocking.md");
  writeFileSync(noted, "## 止める指摘\n\n- kit/gate.ts:1 生き残った変異\n");
  const r = reviewInput(base, dir, ["9", reviewed, noted]);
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

test("審査の入力: 生き残りが無ければ、確かめたコミットだけを残して進む（合格の記録が使い、審査役には渡さない）", (t) => {
  const { base, dir } = repo(t);
  const head = commit(dir, { "kit/gate.ts": "export const a = 10;\n" });
  const r = reviewInput(base, dir, ["9"], { mode: "none" });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.mutants, `確かめたコミット: ${head}\n`);
  assert.doesNotMatch(r.stdout, /mutants/);
});

test("審査の入力: 生き残りがどれも記録にあれば進み、残した数を伝える。記録の理由が空なら止まる", (t) => {
  const { base, dir } = repo(t);
  const entry = {
    file: "kit/gate.ts",
    code: "export const b = 20;",
    nth: "1/1",
    at: 1,
    change: "a → b",
    reason: "振る舞いが同じ",
  };
  const gate = "export const a = 1;\nexport const b = 20;\nexport const c = 3;\n";
  const head = commit(dir, { "kit/gate.ts": gate, "kit.mutants.json": JSON.stringify([entry]) });
  const r = reviewInput(base, dir, ["9"], { mode: "one" });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /理由を記録して残したもの 1 件/);
  assert.equal(r.mutants, `確かめたコミット: ${head}\n`);

  commit(dir, { "kit.mutants.json": JSON.stringify([{ ...entry, reason: " " }]) });
  const empty = reviewInput(base, dir, ["9"], { mode: "one" });
  assert.equal(empty.status, 1);
  assert.match(empty.stderr, /kit\.mutants\.json の 1 件目に[^\n]*空でない理由/);
});

const SOURCE: Record<string, string> = { "a.py": "def f():\n    x = 1\n    return x\n", "b.py": "y = 2\ny = 2\n" };
const read = (file: string) => SOURCE[file] ?? assert.fail(`${file} は読まない`);
const X = { file: "a.py", code: "x = 1", nth: "1/1", at: 5, change: "1 → 0", reason: "振る舞いが同じ" };

test("記録: 行がずれても、字下げが変わっても当たる。行の中身・位置・変異・ファイルのどれかが違えば当たらず、新しい生き残りと数える", () => {
  const output = "\n  a.py:2:9 1 → 0  \n";
  assert.deepEqual(checkSurvivors(output, [X], read), { left: [], kept: 1, stale: [] });
  const moved = () => "# 足した行\n\nx = 1\n";
  assert.deepEqual(checkSurvivors("a.py:3:5 1 → 0", [X], moved), { left: [], kept: 1, stale: [] });
  for (const other of [{ code: "x = 10" }, { nth: "1/2" }, { at: 1 }, { change: "1 → 2" }, { file: "b.py" }]) {
    const entry = { ...X, ...other };
    assert.deepEqual(checkSurvivors(output, [entry], read), { left: ["a.py:2:9 1 → 0"], kept: 0, stale: [entry] });
  }
});

test("記録: 行も桁も 2 桁のものを読む", () => {
  const lines = [...Array.from({ length: 11 }, () => "pass"), `${" ".repeat(8)}z = 3`].join("\n");
  const entry = { file: "c.py", code: "z = 3", nth: "1/1", at: 5, change: "3 → 0", reason: "同じ" };
  assert.deepEqual(
    checkSurvivors("c.py:12:13 3 → 0", [entry], () => lines),
    { left: [], kept: 1, stale: [] },
  );
});

test("記録: 同じ中身の行が増えたら、前からある行の記録では、どの行の生き残りも残さない（変えた行の生き残りだけが出力にあるときも）", () => {
  const only = { file: "b.py", code: "y = 2", nth: "1/1", at: 5, change: "2 → 0", reason: "同じ" };
  for (const line of ["b.py:1:5 2 → 0", "b.py:2:5 2 → 0"]) {
    assert.deepEqual(checkSurvivors(line, [only], read), { left: [line], kept: 0, stale: [only] });
  }
  const output = "b.py:1:5 2 → 0\nb.py:2:5 2 → 0";
  const [first, second] = [
    { ...only, nth: "1/2" },
    { ...only, nth: "2/2" },
  ];
  assert.deepEqual(checkSurvivors(output, [first], read), { left: ["b.py:2:5 2 → 0"], kept: 1, stale: [] });
  assert.deepEqual(checkSurvivors(output, [second, first], read), { left: [], kept: 2, stale: [] });
  // 1 件で残せるのは 1 つだけ
  assert.equal(checkSurvivors("b.py:1:5 2 → 0\nb.py:1:5 2 → 0", [first], read).left.length, 1);
});

test("記録: 位置を読めない行は残せない。足すときの形は、理由を空にして示し、そのままでは読み込みで止まる", () => {
  assert.deepEqual(checkSurvivors("変異が 1 つ残った", [X], read).left, ["変異が 1 つ残った"]);
  const template = allowedTemplate(["変異が 1 つ残った", "a.py:2:9 1 → 0", "b.py:1:5 2 → 0"], read);
  assert.equal(template.split(",\n").length, 2);
  const entries: unknown = JSON.parse(`[${template}]`);
  assert.ok(Array.isArray(entries));
  assert.deepEqual(entries[0], { ...X, reason: "" });
  assert.throws(() => parseAllowed(entries), /1 件目/);
});

test("記録: 配列でない・項目が欠けている・形が違う・理由が空なら、何件目かを添えて止まる", () => {
  assert.deepEqual(parseAllowed([X]), [X]);
  assert.deepEqual(parseAllowed([]), []);
  assert.throws(() => parseAllowed({}), /配列/);
  for (const wrong of [
    { file: 1 },
    { code: undefined },
    { nth: 1 },
    { at: "5" },
    { change: null },
    { reason: undefined },
    { reason: " " },
  ]) {
    assert.throws(() => parseAllowed([X, { ...X, ...wrong }]), /2 件目/, JSON.stringify(wrong));
  }
  assert.throws(() => parseAllowed(["x"]), /1 件目/);
});

const HEAD = "a".repeat(40);

test("合否: 記録に無い生き残りがあれば、残りを 1 行ずつ挙げて止める", () => {
  const lines = ["a.py:1:2 x → y", "b.py:3:4 p → q"];
  const reason = mutationBlocker(mutantsText(HEAD, lines), HEAD) ?? "";
  assert.match(reason, /生き残った変異/);
  assert.deepEqual(reason.split("\n").slice(1), lines);
});

test("合否: 生き残りが無ければ通し、今のコミットで確かめていなければ（結果が無い、前のコミットの結果）止める", () => {
  assert.equal(mutationBlocker(mutantsText(HEAD, []), HEAD), null);
  for (const text of [null, "", mutantsText("b".repeat(40), [])]) {
    assert.match(mutationBlocker(text, HEAD) ?? "", /今のコミットの変異を確かめていません/);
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

/** dir で kit/review-record.mjs を実行する。posted は、合格を記録したか */
function record(base: string, dir: string, args: string[] = []) {
  const posted = join(base, "posted.txt");
  if (!args.length) rmSync(posted, { force: true });
  writeFileSync(join(base, "record-gh.cjs"), FAKE_RECORD_GH);
  const headRefOid = git(dir, "rev-parse", "HEAD").trim();
  writeFileSync(join(base, "pr.json"), JSON.stringify({ headRefName: "fix/9-sample", headRefOid }));
  const r = spawnSync("node", ["--require", join(base, "record-gh.cjs"), RECORD, "9", ...args], {
    cwd: dir,
    encoding: "utf8",
  });
  return { ...r, posted: existsSync(posted) };
}

test("合格の記録: 生き残った変異が記録に無いか、今のコミットで確かめていなければ、記録せずに止まる", (t) => {
  const { base, dir } = repo(t);
  commit(dir, { "kit/gate.ts": "export const a = 1;\nexport const b = 20;\n" });
  const unchecked = record(base, dir);
  assert.equal(unchecked.status, 1);
  assert.match(unchecked.stderr, /今のコミットの変異を確かめていません/);
  assert.ok(!unchecked.posted);

  reviewInput(base, dir, ["9"], { mode: "one" });
  const bare = record(base, dir);
  assert.equal(bare.status, 1);
  assert.match(bare.stderr, /生き残った変異[^]*kit\/gate\.ts:2:1 a → b/);
  assert.ok(!bare.posted);

  const entry = {
    file: "kit/gate.ts",
    code: "export const b = 20;",
    nth: "1/1",
    at: 1,
    change: "a → b",
    reason: "振る舞いが同じ",
  };
  const reviewed = commit(dir, { "kit.mutants.json": JSON.stringify([entry]) });
  assert.match(record(base, dir).stderr, /今のコミットの変異を確かめていません/, "記録を足したら確かめ直す");
  assert.equal(reviewInput(base, dir, ["9"], { mode: "one" }).status, 0);
  const excused = record(base, dir);
  assert.equal(excused.status, 0, excused.stderr);
  assert.ok(excused.posted);

  // PR の差分が同じまま進んだコミットへの引き継ぎでは、確かめ直さない
  git(dir, "commit", "-q", "--allow-empty", "-m", "差分は同じ");
  const carried = record(base, dir, ["--carry", reviewed]);
  assert.equal(carried.status, 0, carried.stderr);
  // 引き継ぎでなければ、前のコミットの結果では通さない
  assert.match(record(base, dir).stderr, /今のコミットの変異を確かめていません/);
});

test("合格の記録: mutation を書いていないプロジェクトでは、変異の確かめを求めない", (t) => {
  const { base, dir } = repo(t, null);
  commit(dir, { "kit/gate.ts": "export const a = 10;\n" });
  const r = record(base, dir);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(r.posted);
});

/**
 * 偽の Stryker（node --require で先に読み込む）を dir に置く。呼ばれるたびに、受け取った設定を calls.jsonl に 1 行で足し、
 * n 回目（0 から）の結果として results-<n>.json を返す（無ければ失敗する）
 */
function fakeStryker(dir: string) {
  writeFileSync(
    join(dir, "fake.mjs"),
    `import { appendFileSync, existsSync, readFileSync } from "node:fs";
export class Stryker {
  constructor({ mutate, commandRunner, concurrency, timeoutMS }) {
    const calls = existsSync("calls.jsonl") ? readFileSync("calls.jsonl", "utf8").split("\\n").filter(Boolean).length : 0;
    this.n = calls;
    appendFileSync("calls.jsonl", JSON.stringify({ mutate, command: commandRunner.command, concurrency, timeoutMS }) + "\\n");
  }
  async runMutationTest() {
    return JSON.parse(readFileSync("results-" + this.n + ".json", "utf8"));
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
  const script = fileURLToPath(new URL("../kit/node/mutate.mjs", import.meta.url));
  /** ranges に変異を当てた出力と、偽の Stryker が受け取った設定。results は呼ばれた順の結果 */
  return (ranges: string[], results: object[][]) => {
    rmSync(join(dir, "calls.jsonl"), { force: true });
    results.forEach((r, n) => writeFileSync(join(dir, `results-${n}.json`), JSON.stringify(r)));
    for (let n = results.length; existsSync(join(dir, `results-${n}.json`)); n++)
      rmSync(join(dir, `results-${n}.json`));
    const r = spawnSync("node", ["--require", join(dir, "hook.cjs"), script, ...ranges], {
      cwd: dir,
      encoding: "utf8",
    });
    const calls = existsSync(join(dir, "calls.jsonl"))
      ? readFileSync(join(dir, "calls.jsonl"), "utf8")
          .split("\n")
          .filter(Boolean)
          .map((line): unknown => JSON.parse(line))
      : [];
    return { ...r, calls };
  };
}

test("Node のコマンド: 生き残った変異（テストが当たらないものを含む）だけを 1 行に 1 つ出し、無ければ何も出さず、道具が失敗したら失敗する", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "mutate-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, "a.ts"), "const a = 1 < 2;\nif (a) {\n  b();\n}\n");
  const run = fakeStryker(dir);
  const at = (line: number, column: number, endLine: number, endColumn: number) => ({
    fileName: join(realpathSync(dir), "a.ts"),
    location: { start: { line, column }, end: { line: endLine, column: endColumn } },
    mutatorName: "M",
  });
  const killed = { ...at(1, 11, 1, 16), replacement: "true", status: "Killed" };
  const r = run(
    ["a.ts:1-4"],
    [
      [
        killed,
        { ...at(1, 11, 1, 16), replacement: "1 <= 2", status: "Survived" },
        { ...at(2, 8, 4, 2), replacement: "{\n}", status: "NoCoverage" },
      ],
    ],
  );
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, "a.ts:1:11 1 < 2 → 1 <= 2\na.ts:2:8 { b(); } → { }\n");
  assert.equal(r.stderr, "");
  assert.deepEqual(
    r.calls.map((c) => isRecord(c) && c["mutate"]),
    [["a.ts:1-4"]],
    "時間切れが無ければ、当て直さない",
  );
  const none = run(["a.ts:1-4"], [[killed]]);
  assert.deepEqual([none.status, none.stdout, none.stderr], [0, "", ""]);
  assert.notEqual(run(["a.ts:1-4"], []).status, 0, "道具が失敗したら失敗する");
});

test("Node のコマンド: 時間切れの変異だけを、ほかと並べずに長い上限で当て直し、当て直した結果で数える。当て直しても終わらないものは、気づいたと数えて標準エラー出力に挙げる", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "mutate-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, "a.ts"), "const a = 1 < 2;\nif (a) {\n  b();\n}\n");
  const run = fakeStryker(dir);
  const mutant = (replacement: string, status: string) => ({
    fileName: join(realpathSync(dir), "a.ts"),
    location: { start: { line: 1, column: 11 }, end: { line: 1, column: 16 } },
    mutatorName: "M",
    replacement,
    status,
  });
  const r = run(
    ["a.ts:1-4"],
    [
      [mutant("true", "Timeout"), mutant("false", "Timeout"), mutant("1 >= 2", "Killed")],
      [mutant("true", "Survived"), mutant("false", "Timeout"), mutant("1 >= 2", "Survived")],
    ],
  );
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, "a.ts:1:11 1 < 2 → true\n", "負荷で遅れただけの変異は、当て直した結果（見逃し）で数える");
  assert.equal(r.stderr, "時間切れ（当て直しても終わらないので、気づいたと数えた）: a.ts:1:11 1 < 2 → false\n");
  const workers = Math.max(1, Math.floor(availableParallelism() / 2));
  assert.deepEqual(
    r.calls.map((c) => isRecord(c) && [c["mutate"], c["concurrency"], c["timeoutMS"]]),
    [
      [["a.ts:1-4"], workers, 40000],
      [["a.ts:1:10-1:15"], 1, 300000],
    ],
    "同時に当てる変異は CPU の数の半分。当て直しは 1 つずつ、上限を長くする（同じ範囲は 1 度だけ）",
  );
});

test("Node のコマンド: ファイルごとに、そのファイルにたどり着くテストだけを小さいものから 1 つずつ流し、落ちたテストはもう 1 度流す。たどり着くテストが無ければ、テストを流さない", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "mutate-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const files = {
    "src/a.ts": "export const a = 1;",
    "src/b.ts": "export const b = 1;",
    "src/c.ts": 'import { a } from "./a.ts";\nexport const c = a;',
    "test/a.test.ts": 'import { a } from "../src/a.ts"; // ほかより大きい',
    "test/c.test.ts": 'import { c } from "../src/c.ts";',
    "test/other.test.ts": 'import { a } from "../other/src/a.ts";',
  };
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
  const r = fakeStryker(dir)(["src/a.ts:1-2", "src/b.ts:3-3", "src/a.ts:5-5"], [[], []]);
  assert.equal(r.status, 0, r.stderr);
  const twice = (tests: string) => `(node --test "${tests}" || node --test "${tests}")`;
  assert.deepEqual(
    r.calls.map((c) => isRecord(c) && [c["mutate"], c["command"]]),
    [
      [["src/a.ts:1-2", "src/a.ts:5-5"], `${twice("test/c.test.ts")} && ${twice("test/a.test.ts")}`],
      [["src/b.ts:3-3"], "node -e 0"],
    ],
  );
});

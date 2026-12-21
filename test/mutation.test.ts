// 変異の個別計測と、PR 審査の独立性を一時リポジトリで確かめる。
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { isRecord, parseKitConfig } from "../kit/config.ts";
import {
  allowedTemplate,
  checkSurvivors,
  mutationRanges,
  parseAllowed,
  survivorsMessage,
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

const ANALYZE = fileURLToPath(new URL("../kit/analyze-mutation.mjs", import.meta.url));
function analyze(dir: string, mode: string, ...args: string[]) {
  return spawnSync("node", ["--import", `data:text/javascript,process.env.FAKE_MODE='${mode}'`, ANALYZE, ...args], {
    cwd: dir,
    encoding: "utf8",
  });
}

// origin のモードは、テストが origin の URL から固有名を読む（test/kit-export.test.ts）ことを真似て、計測するコピーの origin が
// 元のリポジトリの origin（origin.git）でなければ、最初のテスト実行が落ちたものとして失敗する
const FAKE_MUTATION = `import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
console.error(JSON.stringify(process.argv.slice(2)));
if (process.env.FAKE_MODE === "origin") {
  const url = execFileSync("git", ["remote", "get-url", "origin"], { encoding: "utf8" }).trim();
  if (!url.endsWith("origin.git")) {
    console.log("There were failed tests in the initial test run. origin: " + url);
    process.exit(1);
  }
}
writeFileSync("kit/gate.ts", "// interrupted");
if (process.env.FAKE_MODE === "fail") process.exit(2);
if (process.env.FAKE_MODE === "stop") process.kill(process.pid, "SIGTERM");
if (process.env.FAKE_MODE !== "none") console.log("kit/gate.ts:2:1 a → b");
`;

/**
 * 偽の gh（node --require で先に読み込む）。隣の pr.json を gh pr view の答えに、決まった文を gh issue view の答え（コメントは無し）にし、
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
  if (args[0] === "issue" && args[1] === "view") return args.includes("--json") ? '{"comments":[]}' : "Issue の本文";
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

function reviewInput(base: string, dir: string, args: string[], { author = "someone" } = {}) {
  const fake = mkdtempSync(join(base, "gh-"));
  writeFileSync(join(fake, "gh.cjs"), FAKE_GH);
  const head = git(dir, "rev-parse", "HEAD").trim();
  const pr = {
    baseRefName: "main",
    headRefName: "fix/9-sample",
    headRefOid: head,
    author: { login: author },
    body: "Closes #9",
  };
  writeFileSync(join(fake, "pr.json"), JSON.stringify(pr));
  const r = spawnSync("node", ["--require", join(fake, "gh.cjs"), INPUT, ...args], {
    cwd: dir,
    encoding: "utf8",
  });
  const paths = r.stdout.trim().split("\n").filter(Boolean);
  return { ...r, paths };
}

test("変異の計測は変更行だけ。失敗や中断でも元の作業ツリーを変えない", (t) => {
  const { dir } = repo(t);
  commit(dir, {
    "kit/gate.ts": "export const a = 1;\nexport const b = 20;\nexport const c = 3;\nexport const d = 4;\n",
  });
  const r = analyze(dir, "one");
  assert.equal(r.status, 1);
  assert.match(r.stderr, /\["kit\/gate\.ts:2-2","kit\/gate\.ts:4-4"\]/);
  assert.match(r.stderr, /生き残った変異[^]*kit\/gate\.ts:2:1 a → b/);
  for (const mode of ["fail", "stop"]) {
    const failure = analyze(dir, mode);
    assert.equal(failure.status, 1);
    assert.match(failure.stderr, /未完了/);
    assert.equal(git(dir, "status", "--porcelain"), "");
  }
  const all = analyze(dir, "none", "--all");
  assert.equal(all.status, 0, all.stderr);
  assert.match(all.stderr, /kit\/gate\.ts:1-5/);
});

test("worktree の中から実行しても、計測するコピーの origin は元のリポジトリの origin のままで、計測が完走して生き残りが出る", (t) => {
  const { base, dir } = repo(t);
  const tree = join(base, "worktrees", "feature");
  git(dir, "worktree", "add", "-q", "-b", "feat/1-sample", tree, "main");
  commit(tree, { "kit/gate.ts": "export const a = 1;\nexport const b = 20;\nexport const c = 3;\n" });
  const r = analyze(tree, "origin");
  assert.match(r.stdout, /計測完了/, `${r.stdout}${r.stderr}`);
  assert.match(r.stderr, /生き残った変異[^]*kit\/gate\.ts:2:1 a → b/);
  assert.equal(git(tree, "status", "--porcelain"), "");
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
  // Dependabot の PR は、新しい依存のコードを、審査と承認の前に手元で動かさない（対象のファイルを変えていても動かさない）
  commit(dir, { "kit/gate.ts": "export const a = 10;\n" });
  const bot = reviewInput(base, dir, ["9"], { author: "app/dependabot" });
  assert.equal(bot.status, 0, bot.stderr);
  const none = repo(t, null);
  commit(none.dir, { "kit/gate.ts": "export const a = 10;\n" });
  const r = reviewInput(none.base, none.dir, ["9"]);
  assert.equal(r.status, 0, r.stderr);
});

test("再審査は前回からの差分だけを渡す", (t) => {
  const { base, dir } = repo(t);
  const reviewed = commit(dir, { "kit/gate.ts": "export const a = 10;\nexport const b = 2;\nexport const c = 3;\n" });
  commit(dir, { "kit/gate.ts": "export const a = 10;\nexport const b = 2;\nexport const c = 30;\n" });
  const noted = join(base, "pr-9-blocking.md");
  writeFileSync(noted, "## 止める指摘\n\n- kit/gate.ts:1 生き残った変異\n");
  const r = reviewInput(base, dir, ["9", reviewed, noted]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(readFileSync(join(dir, ".git", "agent-review", "pr-9-delta.diff"), "utf8"), /c = 30/);
});

test("未コミットの変更がある場合は審査と変異の計測を止める", (t) => {
  const { base, dir } = repo(t);
  commit(dir, { "kit/gate.ts": "changed" });
  writeFileSync(join(dir, "docs/a.md"), "dirty");
  for (const r of [reviewInput(base, dir, ["9"]), analyze(dir, "none")]) {
    assert.equal(r.status, 1);
    assert.match(r.stderr, /未コミット/);
  }
});

test("週次の変異計測は9日前の変更を除き、7日前に変更した行だけを渡す", (t) => {
  const { dir } = repo(t);
  const { env } = z
    .object({ env: z.custom<Record<string, string | undefined>>((v) => typeof v === "object" && v !== null) })
    .parse(globalThis.process);
  const change = (days: number, b: number) => {
    const date = new Date(Date.now() - days * 86400000).toISOString();
    writeFileSync(join(dir, "kit/gate.ts"), `export const a = 10;\nexport const b = ${b};\nexport const c = 3;\n`);
    execFileSync("git", ["-c", "user.name=test", "-c", "user.email=test@example.com", "commit", "-qam", "change"], {
      cwd: dir,
      env: { ...env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
    });
  };
  change(9, 2);
  change(7, 20);
  const result = analyze(dir, "none", "--recent");
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /^\["kit\/gate\.ts:2-2"\]$/m);
});

test("週次の変異計測は、前回成功したコミット（--since）から後の変更を、8 日より前でも渡す。履歴に無い SHA なら 8 日分にする", (t) => {
  const { dir } = repo(t);
  const { env } = z
    .object({ env: z.custom<Record<string, string | undefined>>((v) => typeof v === "object" && v !== null) })
    .parse(globalThis.process);
  const change = (days: number, a: number, b: number) => {
    const date = new Date(Date.now() - days * 86400000).toISOString();
    writeFileSync(join(dir, "kit/gate.ts"), `export const a = ${a};\nexport const b = ${b};\nexport const c = 3;\n`);
    execFileSync("git", ["-c", "user.name=test", "-c", "user.email=test@example.com", "commit", "-qam", "change"], {
      cwd: dir,
      env: { ...env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
    });
    return git(dir, "rev-parse", "HEAD").trim();
  };
  // 12 日前に成功した計測の後、10 日前の変更（2 行目）が、失敗した週のせいで測られずに残っている
  const measured = change(12, 10, 2);
  change(10, 10, 20);
  const since = analyze(dir, "none", "--since", measured);
  assert.equal(since.status, 0, since.stderr);
  assert.match(since.stderr, /^\["kit\/gate\.ts:2-2"\]$/m);
  const recent = analyze(dir, "none", "--recent");
  assert.match(recent.stdout, /変異の対象となる変更はありません/, "8 日分だけでは測られない");
  const unknown = analyze(dir, "none", "--since", "f".repeat(40));
  assert.equal(unknown.status, 0, unknown.stderr);
  assert.match(unknown.stdout, /履歴に無い/);
  assert.equal(analyze(dir, "none", "--since", "main").status, 1, "40 文字の SHA でなければ止める");
});

test("変異の計測は記録済みの生き残りを除き、空の理由は拒否する", (t) => {
  const { dir } = repo(t);
  const entry = {
    file: "kit/gate.ts",
    code: "export const b = 20;",
    nth: "1/1",
    at: 1,
    change: "a → b",
    reason: "振る舞いが同じ",
  };
  const gate = "export const a = 1;\nexport const b = 20;\nexport const c = 3;\n";
  commit(dir, { "kit/gate.ts": gate, "kit.mutants.json": JSON.stringify([entry]) });
  const r = analyze(dir, "one", "--recent");
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /^\["kit\/gate\.ts:2-2"\]$/m, "8日分の履歴がなくても初回コミットからの差分だけを渡す");
  assert.match(r.stdout, /理由を記録して残したもの 1 件/);
  commit(dir, { "kit.mutants.json": JSON.stringify([{ ...entry, reason: " " }]) });
  const empty = analyze(dir, "one");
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

/** 偽の gh（kit/review-record.mjs 用）。PR は隣の pr.json、記録した合格は隣の posted.txt に書く */
const FAKE_RECORD_GH = `const cp = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const { syncBuiltinESMExports } = require("node:module");
const real = cp.spawnSync;
cp.spawnSync = (command, args, options) => {
  if (command === "git" && args[0] === "cat-file" && fs.existsSync(path.join(__dirname, "unreadable")) &&
      args[2] === real("git", ["rev-parse", "HEAD"], options).stdout.trim() + ":kit/gate.ts")
    return { status: 1, stdout: "", stderr: "読み取り失敗" };
  if (command !== "gh") return real(command, args, options);
  const ok = (stdout) => ({ status: 0, stdout, stderr: "" });
  if (args[0] === "pr") return ok(fs.readFileSync(path.join(__dirname, "pr.json"), "utf8"));
  if (args[0] === "repo") return ok("o/r");
  if (args[1] === "user") return ok("reviewer");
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
function record(base: string, dir: string, args: string[] = [], verdict = true, evidence = true) {
  const posted = join(base, "posted.txt");
  if (!args.length) rmSync(posted, { force: true });
  writeFileSync(join(base, "record-gh.cjs"), FAKE_RECORD_GH);
  const headRefOid = git(dir, "rev-parse", "HEAD").trim();
  const comments = verdict
    ? [
        {
          author: { login: "reviewer" },
          body: [
            "## 審査の結果（1 回目）",
            ...(evidence
              ? [
                  "審査環境 claude 設定",
                  "要件 合格",
                  "要件根拠 kit/gate.ts:1",
                  "正しさ 合格",
                  "正しさ根拠 kit/gate.ts:1",
                  "セキュリティ 合格 pr-9.diff 1件",
                  "セキュリティ根拠 kit/gate.ts:1",
                ]
              : []),
            existsSync(join(dir, ".git", "agent-review", "pr-9-head.txt"))
              ? readFileSync(join(dir, ".git", "agent-review", "pr-9-head.txt"), "utf8")
              : "",
          ].join("\n"),
        },
      ]
    : [];
  writeFileSync(
    join(base, "pr.json"),
    JSON.stringify({ baseRefName: "main", headRefName: "fix/9-sample", headRefOid, comments }),
  );
  const r = spawnSync("node", ["--require", join(base, "record-gh.cjs"), RECORD, "9", ...args], {
    cwd: dir,
    encoding: "utf8",
  });
  return { ...r, posted: existsSync(posted) };
}

test("合格の記録は削除時だけ分岐点を参照し、変更後の読み取り失敗なら止まる", (t) => {
  const { base, dir } = repo(t);
  commit(dir, { "kit/gate.ts": "export const value = 1;\n" });
  assert.equal(reviewInput(base, dir, ["9"]).status, 0);
  writeFileSync(join(base, "unreadable"), "");
  assert.equal(record(base, dir).posted, false);
  git(dir, "rm", "kit/gate.ts");
  git(dir, "commit", "-qm", "削除");
  assert.equal(reviewInput(base, dir, ["9"]).status, 0);
  const deleted = record(base, dir);
  assert.ok(deleted.posted, deleted.stderr);
});

test("合格の記録は変異の結果によらず審査入力のコミットを確認する", (t) => {
  const { base, dir } = repo(t);
  const reviewed = commit(dir, { "kit/gate.ts": "export const a = 1;\nexport const b = 20;\n" });
  const unchecked = record(base, dir);
  assert.equal(unchecked.status, 1);
  assert.match(unchecked.stderr, /今のコミットの審査入力がありません/);
  assert.ok(!unchecked.posted);

  const input = reviewInput(base, dir, ["9"]);
  assert.equal(input.status, 0, input.stderr);
  assert.doesNotMatch(input.stderr, /kit\/gate\.ts:2-2/);
  assert.ok(!existsSync(join(dir, ".git", "agent-review", "pr-9-mutants.txt")));
  const missing = record(base, dir, [], false);
  assert.match(missing.stderr, /審査結果コメント/);
  assert.ok(!missing.posted);
  const bare = record(base, dir, [], true, false);
  assert.equal(bare.status, 1, "判定行だけでは記録しない");
  assert.ok(!bare.posted);
  const excused = record(base, dir);
  assert.equal(excused.status, 0, excused.stderr);
  assert.ok(excused.posted);

  // PR の差分が同じまま進んだコミットへの引き継ぎでは、確かめ直さない
  git(dir, "commit", "-q", "--allow-empty", "-m", "差分は同じ");
  const carried = record(base, dir, ["--carry", reviewed]);
  assert.equal(carried.status, 0, carried.stderr);
  // 引き継ぎでなければ、前のコミットの結果では通さない
  assert.match(record(base, dir).stderr, /今のコミットの審査入力がありません/);
});

test("合格の記録: mutation を書いていないプロジェクトでは、変異の確かめを求めない", (t) => {
  const { base, dir } = repo(t, null);
  commit(dir, { "kit/gate.ts": "export const a = 10;\n" });
  assert.equal(reviewInput(base, dir, ["9"]).status, 0);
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
  constructor(options) {
    const calls = existsSync("calls.jsonl") ? readFileSync("calls.jsonl", "utf8").split("\\n").filter(Boolean).length : 0;
    this.n = calls;
    appendFileSync("calls.jsonl", JSON.stringify(options) + "\\n");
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
  assert.equal(r.calls.length, 1, "時間切れが無ければ、当て直さない");
  const [call] = r.calls;
  assert.ok(isRecord(call));
  assert.deepEqual(
    [call["mutate"], call["plugins"], call["testRunner"], call["coverageAnalysis"], call["inPlace"]],
    [
      ["a.ts:1-4"],
      [fileURLToPath(new URL("../kit/node/stryker-runner.mjs", import.meta.url))],
      "kit-node",
      "perTest",
      true,
    ],
    "テストは kit-node で流し、変異ごとに、それを通ったテストだけを選ばせる",
  );
  const none = run(["a.ts:1-4"], [[killed]]);
  assert.deepEqual([none.status, none.stdout, none.stderr], [0, "", ""]);
  assert.notEqual(run(["a.ts:1-4"], []).status, 0, "道具が失敗したら失敗する");
});

test("Node のコマンド: 時間切れの変異だけを、ほかと並べずに長い上限で当て直し、当て直した結果で数える。当て直しても終わらないものは未完了として失敗する", (t) => {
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
  assert.equal(r.status, 1, r.stderr);
  assert.equal(r.stdout, "a.ts:1:11 1 < 2 → true\n", "負荷で遅れただけの変異は、当て直した結果（見逃し）で数える");
  assert.equal(r.stderr, "時間切れ（未完了）: a.ts:1:11 1 < 2 → false\n");
  const workers = Math.max(1, Math.min(4, Math.floor(availableParallelism() / 2)));
  assert.deepEqual(
    r.calls.map((c) => isRecord(c) && [c["mutate"], c["concurrency"], c["timeoutMS"], c["timeoutFactor"]]),
    [
      [["a.ts:1-4"], workers, 40000, 1.5],
      [["a.ts:1:10-1:15"], 1, 60000, 5],
    ],
    "同時に当てる変異は CPU の数の半分。当て直しは 1 つずつ、上限を長くする（同じ範囲は 1 度だけ）",
  );
});

test("記録に無い生き残りの知らせ: 次にすることの後に、生き残りを 1 行に 1 つ並べる", () => {
  const lines = survivorsMessage(["src/a.ts:1:1 a → b", "src/b.ts:2:3 c → d"]).split("\n");
  assert.match(lines[0] ?? "", /テストを足して消してください。.*kit\.mutants\.json/);
  assert.deepEqual(lines.slice(1), ["src/a.ts:1:1 a → b", "src/b.ts:2:3 c → d"]);
});

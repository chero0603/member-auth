// 書き出した先の PR の審査で、元の版と同じファイルを外すこと（kit/review-input.mjs。比べるのは kit/upstream.mjs、判定は
// kit/upstream.ts）。元の git リポジトリから、書き出しのスクリプトで一時的なコピー先（GitHub の代わりの bare リポジトリを origin に
// する）へ届け、その PR で審査の入力を作る。偽の gh は、GitHub の API の答えを、元の git リポジトリから作る
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { isRecord } from "../kit/config.ts";
import { githubTree, JUDGES } from "../kit/upstream.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const INPUT = join(ROOT, "kit/review-input.mjs");
const VERIFY = join(ROOT, "kit/verify.mjs");
const SOURCE = "some-one/kit";
const BRANCH = "chore/9-kit-update";

/** dir のリポジトリで git を動かす（コミットの名前は仮のもの） */
const git = (dir: string, ...args: string[]) =>
  execFileSync(
    "git",
    ["-c", "user.name=test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", ...args],
    { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
  ).trim();

/** dir にファイルを書く（中身が null なら消す） */
function put(dir: string, files: Record<string, string | null>) {
  for (const [name, text] of Object.entries(files)) {
    const path = join(dir, name);
    if (text === null) rmSync(path);
    else {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, text);
    }
  }
}

/** dir の今の中身をコミットし、その SHA を返す */
function commit(dir: string, files: Record<string, string | null> = {}) {
  put(dir, files);
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "--allow-empty", "-m", "c");
  return git(dir, "rev-parse", "HEAD");
}

/**
 * 偽の gh（node --require で先に読み込む）。隣の state.json の pr を gh pr view の答えに、決まった文を gh issue view の答えに
 * する。gh api は、元のリポジトリ（state.source）から GitHub の API と同じ形の答えを作り、聞かれた先を calls.txt に残す。
 * state.answers の鍵を含む先には、その値（null なら失敗）を答える。statuses への書き込みは受けるだけにする
 */
const FAKE_GH = `const cp = require("node:child_process");
const fs = require("node:fs");
const { join } = require("node:path");
const { syncBuiltinESMExports } = require("node:module");
const state = JSON.parse(fs.readFileSync(join(__dirname, "state.json"), "utf8"));
const real = { exec: cp.execFileSync, spawn: cp.spawnSync };
const git = (...args) => real.exec("git", args, { cwd: state.source, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
const notFound = () => Object.assign(new Error("Command failed: gh"), { status: 1, stderr: "gh: Not Found (HTTP 404)\\n" });
const api = (route) => {
  fs.appendFileSync(join(__dirname, "calls.txt"), route + "\\n");
  if (/\\/statuses\\//.test(route)) return "";
  const answer = Object.entries(state.answers).find(([part]) => route.includes(part));
  if (answer && answer[1] === null) throw notFound();
  if (answer) return answer[1];
  const path = /^repos\\/some-one\\/kit\\/(.*)$/.exec(route)?.[1];
  if (path === undefined) throw notFound();
  if (path === "git/ref/heads/main") return JSON.stringify({ object: { type: "commit", sha: git("rev-parse", "main") } });
  const compare = /^compare\\/(\\w+)\\.\\.\\.(\\w+)$/.exec(path);
  if (compare) return JSON.stringify({ merge_base_commit: { sha: git("merge-base", compare[1], compare[2]) } });
  const tree = /^git\\/trees\\/(\\w+)\\?recursive=1$/.exec(path)?.[1];
  if (tree) {
    const entries = git("ls-tree", "-r", "-t", "-z", tree).split("\\0").filter(Boolean).map((line) => {
      const [, mode, type, sha, path] = /^(\\d+) (\\w+) (\\w+)\\t(.*)$/.exec(line);
      return { path, mode, type, sha };
    });
    return JSON.stringify({ sha: tree, tree: entries, truncated: false });
  }
  const blob = /^git\\/blobs\\/(\\w+)$/.exec(path)?.[1];
  if (blob) {
    const bytes = real.exec("git", ["cat-file", "blob", blob], { cwd: state.source });
    return JSON.stringify({ encoding: "base64", content: bytes.toString("base64").replace(/.{60}/g, "$&\\n") });
  }
  throw notFound();
};
const gh = (args) => {
  if (args[0] === "pr" && args[1] === "view") return JSON.stringify(state.pr);
  if (args[0] === "issue" && args[1] === "view") return "Issue の本文";
  if (args[0] === "repo" && args[1] === "view") return "you/app";
  if (args[0] === "api") return api(args[1]);
  throw new Error("偽の gh が知らない呼び出し");
};
cp.execFileSync = (command, args, options) => (command === "gh" ? gh(args) : real.exec(command, args, options));
cp.spawnSync = (command, args, options) => {
  if (command !== "gh") return real.spawn(command, args, options);
  try {
    return { status: 0, stdout: gh(args), stderr: "" };
  } catch (e) {
    return { status: 1, stdout: "", stderr: e.stderr ?? e.message };
  }
};
syncBuiltinESMExports();
`;

/** 偽の変異のコマンド。受け取った範囲を出す */
const FAKE_MUTATION = 'console.log("ARGS " + JSON.stringify(process.argv.slice(2)));\n';
/** コピー先の kit.config.json（このリポジトリのものから、コピー先に無いコマンドを除き、確かめのコマンドを目印を書くだけにする） */
const copyConfig = () => {
  const config: unknown = JSON.parse(readFileSync(join(ROOT, "kit.config.json"), "utf8"));
  assert.ok(isRecord(config));
  const { codeReview: _, nodeVersionFile: __, ...rest } = config;
  const mark = (name: string) => `node -e "require('fs').appendFileSync('../ran.txt', '${name} ')"`;
  return JSON.stringify({
    ...rest,
    project: { owner: "you", number: 5 },
    commands: {
      install: mark("install"),
      check: mark("check"),
      test: mark("test"),
      secrets: mark("secrets"),
      format: "true",
    },
    securityReviewPaths: [".claude/", "kit/", "kit.config.json"],
    mutation: { paths: ["kit/", "src/"], extensions: [".ts"], command: "node fake-mutation.mjs" },
  });
};

const V1 = {
  "kit/manifest.json": JSON.stringify({
    core: {
      files: ["kit/", ".claude/skills/", ".github/ISSUE_TEMPLATE/", "docs/dev-process.md"],
      settings: "kit/settings.core.json",
      create: {},
    },
    presets: { p: { description: "p", files: ["kit/npm.ts", "biome.json"], create: {} } },
  }),
  "kit/settings.core.json": JSON.stringify({ permissions: { deny: ["Bash(a)"] } }),
  "kit/gate.ts": "export const gate = 1;\n",
  "kit/tool.mjs": "// 道具 1\n",
  "kit/local.mjs": "// 1 行目\n// 2 行目\n",
  "kit/deleted.mjs": "// 消せる道具 1\n",
  "kit/old.mjs": "// 次の版で無くなる\n",
  "kit/npm.ts": "export const npm = 1;\n",
  "docs/dev-process.md": "文書 1\n",
  ".claude/skills/pr-merge/SKILL.md": "手順 1\n",
  ".github/ISSUE_TEMPLATE/task.yml": 'name: 1\nprojects: ["some-one/1"]\n',
  "biome.json": '{ "v": 1 }\n',
  // 元のリポジトリだけのファイル（届けない）
  "src/app.ts": "export const app = 1;\n",
  ".claude/settings.json": '{ "own": 1 }\n',
};
const V2 = {
  "kit/settings.core.json": JSON.stringify({ permissions: { deny: ["Bash(a)", "Bash(b)"] } }),
  "kit/gate.ts": "export const gate = 2;\n",
  "kit/tool.mjs": "// 道具 2\n",
  "kit/local.mjs": "// 1 行目\n// 2 行目を直した\n",
  "kit/deleted.mjs": "// 消せる道具 2\n",
  "kit/old.mjs": null,
  "kit/added 追加.mjs": "// 増えた道具\n",
  "kit/npm.ts": "export const npm = 2;\n",
  "docs/dev-process.md": "文書 2\n",
  ".claude/skills/pr-merge/SKILL.md": "手順 2\n",
  ".github/ISSUE_TEMPLATE/task.yml": 'name: 2\nprojects: ["some-one/1"]\n',
  "biome.json": '{ "v": 2 }\n',
  "src/app.ts": "export const app = 2;\n",
};
/** 1 の版から 2 の版への更新で、コピー先（プリセット p）でも元の版と同じになるファイル */
const SAME = [
  ".claude/skills/pr-merge/SKILL.md",
  "biome.json",
  "docs/dev-process.md",
  "kit/added 追加.mjs",
  "kit/deleted.mjs",
  "kit/gate.ts",
  "kit/local.mjs",
  "kit/npm.ts",
  "kit/settings.core.json",
  "kit/tool.mjs",
];

/** 元のリポジトリの今の版を、書き出しのスクリプトで、base の下のコピー先へ届ける */
const deliverIn = (base: string, ...args: string[]) => {
  const r = spawnSync("node", [join(base, "source/kit/export.mjs"), join(base, "work"), ...args], { encoding: "utf8" });
  // 手元で変えたファイルがあれば、終了コードは 1
  assert.match(r.stdout, /件のファイルを書きました|に上げました/, r.stdout + r.stderr);
};

// 元のリポジトリ（1 の版。source）と、そこから書き出したコピー先（main は 1 の版で、PR のブランチにいる。work）と、その origin
// （origin.git）。作るのに時間が掛かるので、テストごとに写して使う
const template = mkdtempSync(join(tmpdir(), "upstream-template-"));
after(() => rmSync(template, { recursive: true, force: true }));
{
  const source = join(template, "source");
  const dir = join(template, "work");
  for (const path of [source, dir]) {
    mkdirSync(path);
    git(path, "init", "-q", "-b", "main");
    git(path, "config", "core.autocrlf", "false");
  }
  mkdirSync(join(source, "kit"));
  for (const file of ["kit/export.mjs", "kit/export.ts", "kit/config.ts"])
    copyFileSync(join(ROOT, file), join(source, file));
  git(source, "remote", "add", "origin", `git@github.com:${SOURCE}.git`);
  commit(source, V1);
  put(dir, { "kit.config.json": copyConfig(), "fake-mutation.mjs": FAKE_MUTATION });
  deliverIn(template, "--preset", "p");
  commit(dir);
  git(template, "init", "-q", "--bare", "-b", "main", "origin.git");
  // 写した先でも隣の origin.git を指すように、相対のパスにする
  git(dir, "remote", "add", "origin", "../origin.git");
  git(dir, "push", "-q", "origin", "main");
  git(dir, "switch", "-q", "-c", BRANCH);
}

/** テストごとの、元のリポジトリとコピー先。own は、コピー先の main に入っている手元の変更 */
function copy(t: { after: (fn: () => void) => void }, own: Record<string, string | null> | null = null) {
  const base = mkdtempSync(join(tmpdir(), "upstream-"));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  cpSync(template, base, { recursive: true });
  const source = join(base, "source");
  const dir = join(base, "work");
  if (own) {
    commit(dir, own);
    git(dir, "push", "-q", "origin", `${BRANCH}:main`);
  }
  const deliver = () => {
    deliverIn(base, "--update");
  };
  return { base, source, dir, v1: git(source, "rev-parse", "HEAD"), deliver };
}
type Copy = ReturnType<typeof copy>;

/** 元を 2 の版にしてコピー先へ --update で届け、files を足して PR のコミットにする。2 の版のコミットを返す */
function update({ source, dir, deliver }: Copy, files: Record<string, string | null> = {}) {
  const v2 = commit(source, V2);
  deliver();
  commit(dir, files);
  return v2;
}

type Options = { args?: string[]; author?: string; answers?: Record<string, string | null> };
/** コピー先で script を実行する（answers は、GitHub の API の答えの差し替え） */
function withGh({ base, source, dir }: Copy, script: string, { args = [], author = "someone", answers = {} }: Options) {
  const fake = mkdtempSync(join(base, "gh-"));
  const head = git(dir, "rev-parse", "HEAD");
  const pr = { number: 9, headRefName: BRANCH, headRefOid: head, author: { login: author }, body: "Closes #9" };
  writeFileSync(join(fake, "gh.cjs"), FAKE_GH);
  writeFileSync(join(fake, "state.json"), JSON.stringify({ source, pr, answers }));
  const r = spawnSync("node", ["--require", join(fake, "gh.cjs"), script, ...args], { cwd: dir, encoding: "utf8" });
  const calls = join(fake, "calls.txt");
  return { ...r, calls: existsSync(calls) ? readFileSync(calls, "utf8").split("\n").filter(Boolean) : [] };
}
/** コピー先で kit/review-input.mjs を実行する */
function reviewInput(c: Copy, options: Options = {}) {
  const r = withGh(c, INPUT, { ...options, args: ["9", ...(options.args ?? [])] });
  assert.equal(r.status, 0, r.stderr);
  const paths = r.stdout.trim().split("\n");
  const text = (name: string) => {
    const path = paths.find((p) => p.endsWith(name));
    return path === undefined ? null : readFileSync(path, "utf8");
  };
  return { ...r, names: paths.map((p) => p.split(/[\\/]/).at(-1) ?? ""), text };
}
const sorted = (files: string[]) => [...files].sort((a, b) => a.localeCompare(b));
/** 差分に出ているファイル（git が引用符で囲んだ、英数字でないパスは戻す） */
const filesIn = (diff: string | null) =>
  sorted(
    [...(diff ?? "").matchAll(/^diff --git (?:a\/(.*) b\/.*|"a\/(.*)" "b\/.*)$/gm)].map(
      ([, plain, quoted = ""]) =>
        plain ??
        decodeURIComponent(
          quoted.replace(/\\(\d{3})/g, (_, octal: string) => `%${Number.parseInt(octal, 8).toString(16)}`),
        ),
    ),
  );
/** 一覧（pr-9-upstream.md）に書いたファイル */
const listed = (text: string | null) => sorted([...(text ?? "").matchAll(/^- (.*)$/gm)].map((m) => m[1] ?? ""));

test("更新の PR では、元の版と同じファイルを差分から外して一覧に出し、設定・元の版と違うファイル・消したファイルは残す", (t) => {
  const c = copy(t);
  const v2 = update(c, { "kit/old.mjs": null, "src/app.ts": "export const own = 1;\n" });
  const r = reviewInput(c);
  assert.deepEqual(r.names, ["pr-9.diff", "pr-9-upstream.md", "pr-9-mutants.txt", "issue-9.md"]);
  const rest = [
    ".claude/settings.json",
    ".github/ISSUE_TEMPLATE/task.yml",
    ".kit-version",
    "kit/old.mjs",
    "src/app.ts",
  ];
  assert.deepEqual(filesIn(r.text("pr-9.diff")), rest, "Issue のテンプレートは Project の行が元と違う");
  const list = r.text("pr-9-upstream.md");
  assert.deepEqual(listed(list), SAME);
  assert.match(list ?? "", new RegExp(`${SOURCE}[^\\n]*${v2}`), "どの版と比べたかを書く");
  assert.match(r.stderr, new RegExp(`^元の版と同じ: 10 件を審査から外します（${SOURCE} の ${v2.slice(0, 7)}`, "m"));
  assert.match(r.stderr, /^\/security-review: 要る（\.claude\/settings\.json、kit\/old\.mjs）$/m, "残りだけで決める");
  assert.match(
    r.stderr,
    /^正しさの審査: 要る（\/code-review の対象は origin\/main\.\.\.HEAD -- \.claude\/settings\.json \.github\/ISSUE_TEMPLATE\/task\.yml \.kit-version kit\/old\.mjs src\/app\.ts）$/m,
  );
  assert.match(
    r.text("pr-9-mutants.txt") ?? "",
    /^ARGS \["src\/app\.ts:1-1"\]$/m,
    "外したファイルには変異を当てない（コピー先では直せない）",
  );
});

test("残りが .kit-version だけなら、正しさの審査と /security-review は要らない。審査役には .kit-version の差分と一覧を渡す", (t) => {
  const c = copy(t);
  commit(c.source, { "kit/tool.mjs": "// 道具 2\n" });
  c.deliver();
  commit(c.dir);
  const r = reviewInput(c);
  assert.deepEqual(r.names, ["pr-9.diff", "pr-9-upstream.md", "issue-9.md"]);
  assert.deepEqual(filesIn(r.text("pr-9.diff")), [".kit-version"]);
  assert.deepEqual(listed(r.text("pr-9-upstream.md")), ["kit/tool.mjs"]);
  assert.match(r.stderr, /^正しさの審査: 要らない（\.kit-version のほかに、審査するファイルが無い）$/m);
  assert.match(r.stderr, /^\/security-review: 要らない$/m);
});

test("同じとするのは、中身とモードが元の版と 1 字も違わず、main で手元の変更が無かった、元から届くファイルだけ", (t) => {
  // main での手元の変更: local.mjs に足した行、消した deleted.mjs
  const c = copy(t, { "kit/local.mjs": "// 1 行目\n// 2 行目\n// 手元の守り\n", "kit/deleted.mjs": null });
  const v2 = update(c, {
    // 1 字違う
    "docs/dev-process.md": "文書 2 \n",
    // 手元の変更を捨てて、元の版にした（何を捨てたかは、元の審査では見ていない）
    "kit/local.mjs": V2["kit/local.mjs"],
    // 元のリポジトリにある同じ中身だが、元から届くファイルではない
    "src/app.ts": V2["src/app.ts"],
    ".claude/settings.json": V1[".claude/settings.json"],
  });
  assert.equal(readFileSync(join(c.dir, "kit/deleted.mjs"), "utf8"), V2["kit/deleted.mjs"], "--update が戻した");
  // モードは git に直接付ける（Windows の git はファイルのモードを見ない）
  git(c.dir, "update-index", "--chmod=+x", "kit/tool.mjs");
  git(c.dir, "commit", "-q", "-m", "mode");
  git(c.dir, "checkout", "-q", "--", ".");
  // 書けなかったと記録したファイルは、中身が同じでも外さない
  const record = readFileSync(join(c.dir, ".kit-version"), "utf8");
  put(c.dir, { ".kit-version": `${record}unwritten: ${c.v1} kit/npm.ts\n` });
  git(c.dir, "commit", "-q", "-am", "unwritten");
  assert.equal(
    readFileSync(join(c.dir, ".kit-version"), "utf8"),
    `${v2}\npresets: p\nsource: ${SOURCE}\nunwritten: ${c.v1} kit/npm.ts\n`,
  );
  const r = reviewInput(c);
  const changed = [
    "docs/dev-process.md",
    "kit/local.mjs",
    "src/app.ts",
    ".claude/settings.json",
    "kit/deleted.mjs",
    "kit/tool.mjs",
    "kit/npm.ts",
  ];
  const same = SAME.filter((file) => !changed.includes(file));
  assert.deepEqual(listed(r.text("pr-9-upstream.md")), same);
  const diff = filesIn(r.text("pr-9.diff"));
  for (const file of changed) assert.ok(diff.includes(file), `${file} は審査する`);
  for (const file of same) assert.ok(!diff.includes(file), `${file} は外す`);
});

test("コピー先の自分のコードだけを変えた PR は、今までどおり全部を審査する", (t) => {
  const c = copy(t);
  commit(c.dir, { "src/own.ts": "export const own = 1;\n", "kit.config.json": `${copyConfig()}\n` });
  const r = reviewInput(c);
  assert.match(r.stderr, /^元の版と同じ: 外しません（変えたファイルに、元の版と同じものが無い）$/m);
  assert.deepEqual(r.names, ["pr-9.diff", "pr-9-mutants.txt", "issue-9.md"]);
  assert.deepEqual(filesIn(r.text("pr-9.diff")), ["kit.config.json", "src/own.ts"]);
  assert.match(r.stderr, /^正しさの審査: 要る（\/code-review の対象は 9）$/m);
  assert.match(r.stderr, /^\/security-review: 要る（kit\.config\.json）$/m);
});

test("選んでいないプリセットのファイルは、元と同じ中身でも外さない", (t) => {
  const c = copy(t);
  const v2 = update(c, { ".kit-version": `${"0".repeat(40)}\n` });
  put(c.dir, { ".kit-version": `${v2}\npresets:\nsource: ${SOURCE}\n` });
  commit(c.dir);
  const r = reviewInput(c);
  assert.deepEqual(
    listed(r.text("pr-9-upstream.md")),
    SAME.filter((file) => !["biome.json", "kit/npm.ts"].includes(file)),
  );
});

test("確かめられないときは、外さずに全部を審査し、理由を出す", (t) => {
  const c = copy(t);
  const v2 = update(c);
  const record = readFileSync(join(c.dir, ".kit-version"), "utf8");
  assert.equal(record, `${v2}\npresets: p\nsource: ${SOURCE}\n`);
  const head = git(c.dir, "rev-parse", "HEAD");
  const all = sorted([...SAME, ".claude/settings.json", ".github/ISSUE_TEMPLATE/task.yml", ".kit-version"]);
  /** 全部を審査する形になり、理由（reason）を出す */
  const full = (reason: RegExp, options: Options = {}, files = all) => {
    const r = reviewInput(c, options);
    assert.match(r.stderr, reason);
    assert.match(r.stderr, /^元の版と同じ: 外しません（/m, String(reason));
    assert.deepEqual(filesIn(r.text("pr-9.diff")), files, String(reason));
    assert.equal(r.text("pr-9-upstream.md"), null, "外さなければ一覧も渡さない");
    assert.match(r.stderr, /^正しさの審査: 要る（\/code-review の対象は 9）$/m);
    assert.match(r.stderr, /^\/security-review: 要る/m);
    return r;
  };
  /** PR の .kit-version を text（null なら消す）にして確かめ、戻す */
  const withRecord = (text: string | null, reason: RegExp) => {
    commit(c.dir, { ".kit-version": text });
    const r = full(reason);
    git(c.dir, "reset", "-q", "--hard", head);
    return r;
  };
  assert.deepEqual(listed(reviewInput(c).text("pr-9-upstream.md")), SAME, "確かめられれば外す");

  // 元のリポジトリを読めない（どの段階で失敗しても）
  for (const part of ["git/ref/", "compare/", `trees/${v2}`, `trees/${c.v1}`, "git/blobs/"])
    full(/元のリポジトリ（some-one\/kit）を読めない。gh: Not Found \(HTTP 404\)/, { answers: { [part]: null } });
  // 読めても、想定した形でない（JSON でない、欄が無い、一覧が途中で切れている、kit/manifest.json が無いか形が違う）
  const manifest = { content: btoa("{}") };
  const bad: Record<string, string>[] = [
    { "git/ref/": "<html>" },
    { "compare/": "null" },
    { [`trees/${v2}`]: JSON.stringify({ tree: [], truncated: false }) },
    { [`trees/${c.v1}`]: JSON.stringify({ tree: [], truncated: true }) },
    { "git/blobs/": JSON.stringify(manifest) },
  ];
  for (const answers of bad) full(/元のリポジトリ（some-one\/kit）から読んだ答えが、想定した形でない/, { answers });

  // PR の版が、元の main に入っていない（まだマージしていないブランチのコミット）
  git(c.source, "switch", "-q", "-c", "topic");
  const topic = commit(c.source, { "kit/tool.mjs": "// 審査していない道具\n" });
  git(c.source, "switch", "-q", "main");
  commit(c.dir, { ".kit-version": record.replace(v2, topic), "kit/tool.mjs": "// 審査していない道具\n" });
  full(new RegExp(`PR の版（${topic.slice(0, 7)}）が、元のリポジトリ（some-one/kit）の main に入っていない`));
  git(c.dir, "reset", "-q", "--hard", head);

  // PR の .kit-version が無い・読めない・書き出しが書く形でない
  withRecord(null, /この PR の \.kit-version/);
  withRecord(`main\npresets: p\nsource: ${SOURCE}\n`, /この PR の \.kit-version/);
  withRecord(`${record}知らない行\n`, /この PR の \.kit-version/);
  // PR が、元のリポジトリの記録を書き換えた。書き換えた先には聞かない
  const fake = withRecord(record.replace(SOURCE, "evil/kit"), /この PR が、元のリポジトリの記録を変えている/);
  assert.deepEqual(fake.calls, []);
  withRecord(record.replace(`source: ${SOURCE}\n`, ""), /この PR が、元のリポジトリの記録を変えている/);

  // main に記録が無い（今までの版で書き出したコピー先）か、.kit-version が無い（元のリポジトリ自身など）
  const setMain = (text: string | null) => {
    git(c.dir, "switch", "-q", "main");
    commit(c.dir, { ".kit-version": text });
    git(c.dir, "push", "-q", "origin", "main");
    git(c.dir, "switch", "-q", BRANCH);
  };
  setMain(`${c.v1}\npresets: p\n`);
  assert.deepEqual(full(/main の \.kit-version に、元のリポジトリの記録（source:）が無い/).calls, []);
  setMain(null);
  assert.deepEqual(full(/main の \.kit-version に、元のリポジトリの記録（source:）が無い/).calls, []);
});

test("元の前の版に戻す PR は、元の main に入っている版でも、外さずに全部を審査する（直した守りを戻しうる）", (t) => {
  const c = copy(t);
  const v2 = update(c);
  git(c.dir, "push", "-q", "origin", `${BRANCH}:main`);
  // 元の作業ツリーが古いまま --update した
  git(c.source, "checkout", "-q", c.v1);
  c.deliver();
  commit(c.dir);
  const r = reviewInput(c);
  assert.match(
    r.stderr,
    new RegExp(
      `元の版と同じ: 外しません（PR の版（${c.v1.slice(0, 7)}）が、main の版（${v2.slice(0, 7)}）より後のものでない`,
    ),
  );
  assert.ok(filesIn(r.text("pr-9.diff")).includes("kit/tool.mjs"));
});

test("見分けるスクリプトを、元の版と違うものに変えた PR では、外さずに全部を審査する", (t) => {
  const c = copy(t);
  update(c, { "kit/gate.ts": "export const gate = 3;\n" });
  const r = reviewInput(c);
  assert.match(
    r.stderr,
    /元の版と同じ: 外しません（見分けるスクリプト（kit\/gate\.ts）を、元の版と違うものに変えている/,
  );
  assert.ok(filesIn(r.text("pr-9.diff")).includes("kit/tool.mjs"));
  assert.equal(r.text("pr-9-upstream.md"), null);
});

test("元のコミットのファイルの一覧は、途中で切れたものと、想定した形でないものを読まない", () => {
  const blob = { path: "kit/a b.mjs", mode: "100755", type: "blob", sha: "a".repeat(40) };
  const directory = { path: "kit", mode: "040000", type: "tree", sha: "b".repeat(40) };
  assert.deepEqual(
    githubTree({ tree: [directory, blob], truncated: false }),
    new Map([["kit/a b.mjs", `100755 blob ${"a".repeat(40)}`]]),
    "ディレクトリは入れない",
  );
  for (const raw of [
    null,
    [blob],
    { tree: [blob] },
    { tree: [blob], truncated: true },
    { truncated: false },
    { tree: { 0: blob }, truncated: false },
    { tree: [blob, "kit/b.mjs"], truncated: false },
    { tree: [blob, { ...blob, path: 1 }], truncated: false },
    { tree: [blob, { ...blob, mode: undefined }], truncated: false },
    { tree: [blob, { ...blob, sha: null }], truncated: false },
  ]) {
    assert.equal(githubTree(raw), null, JSON.stringify(raw));
  }
});

test("見分けるスクリプトの一覧は、kit/review-input.mjs と、そこから読み込むファイルのすべて", () => {
  const found = new Set<string>();
  const visit = (file: string) => {
    if (found.has(file)) return;
    found.add(file);
    for (const [, name = ""] of readFileSync(join(ROOT, file), "utf8").matchAll(/\bfrom "\.\/([\w.-]+)"/g))
      visit(`kit/${name}`);
  };
  visit("kit/review-input.mjs");
  assert.ok(found.size > 5, "読み込むファイルが見つかる");
  assert.deepEqual(sorted(JUDGES), sorted([...found]));
});

test("2 回目の審査でも、元の版と同じファイルを、前の回からの差分から外す", (t) => {
  const c = copy(t);
  const before = git(c.dir, "rev-parse", "HEAD");
  update(c);
  const noted = join(c.base, "pr-9-blocking.md");
  writeFileSync(noted, "## 止める指摘\n\nなし\n");
  const r = reviewInput(c, { args: [before, noted] });
  assert.deepEqual(r.names, ["pr-9-delta.diff", "pr-9-blocking.md", "pr-9-upstream.md", "issue-9.md"]);
  assert.deepEqual(filesIn(r.text("pr-9-delta.diff")), [
    ".claude/settings.json",
    ".github/ISSUE_TEMPLATE/task.yml",
    ".kit-version",
  ]);
  assert.deepEqual(listed(r.text("pr-9-upstream.md")), SAME);
  assert.doesNotMatch(r.stderr, /正しさの審査/, "2 回目は正しさの審査をしない");
});

test("Dependabot の PR では比べない（審査は今までどおり）", (t) => {
  const c = copy(t);
  update(c);
  const r = reviewInput(c, { author: "app/dependabot" });
  assert.match(r.stderr, /^元の版と同じ: 外しません（Dependabot の PR）$/m);
  assert.deepEqual(r.calls, []);
  assert.ok(filesIn(r.text("pr-9.diff")).includes("kit/tool.mjs"));
});

test("node kit/verify.mjs は、審査から外れるファイルだけの PR でも、依存を入れ、通しの確かめと秘密の値の検査をすべて行う", (t) => {
  const c = copy(t);
  update(c);
  assert.match(reviewInput(c).stderr, /件を審査から外します/);
  const r = withGh(c, VERIFY, {});
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(readFileSync(join(c.base, "ran.txt"), "utf8"), "install test secrets ");
  assert.equal(r.calls.length, 1, "合格を記録する");
});

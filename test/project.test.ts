// Project の状態更新に投稿するスクリプト（kit/project.mjs --status-update）が、ファイルの中身を、kit.config.json の Project に
// 投稿するか。振り返りの時期か（kit/project.mjs --review-due と、判定の kit/review-due.ts）が、状態更新の一覧から
// 終了コードを決めるか。--review-due だけが許可の確認なしで動くか（.claude/settings.json の allow）。GitHub に届かないよう、node --require で先に読み込むファイルから child_process の gh の呼び出しを
// 偽物に差し替え、呼び出しを一時的なファイルに残す（test/project-status.test.ts と同じ）
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { isRecord, parseKitConfig } from "../kit/config.ts";
import { mutationLines } from "../kit/metrics.ts";
import { reviewDue } from "../kit/review-due.ts";

const SCRIPT = fileURLToPath(new URL("../kit/project.mjs", import.meta.url));
const parsed = parseKitConfig(JSON.parse(readFileSync(new URL("../kit.config.json", import.meta.url), "utf8")));
if (!("config" in parsed)) throw new Error(`kit.config.json の形が違います: ${parsed.problems.join("、")}`);
const { project } = parsed.config;

/** 偽の gh が残した呼び出し（引数の配列の配列） */
const parseCalls = (text: string): string[][] => {
  const calls: unknown = JSON.parse(text);
  if (!Array.isArray(calls)) throw new Error("呼び出しの記録が配列ではありません");
  return calls.map((args: unknown) => {
    if (!Array.isArray(args) || !args.every((a) => typeof a === "string"))
      throw new Error("引数が文字列の配列ではありません");
    return args;
  });
};

/** 偽の gh が答える GitHub の状態: Project がある、owner が無い、owner に Project の番号が無い。post は投稿の失敗の文 */
type GitHub = { projectV2: { id: string; url: string } } | { missing: "owner" | "number" };

/**
 * 状態更新の一覧（ページごとの nodes。2 ページ目からは前のページの endCursor で読む）か、読むときに GitHub が断る文。
 * connection なら、それを statusUpdates としてそのまま答える（形の違う答え）
 */
type Updates = { createdAt: string; body: string | null }[][] | string | { connection: unknown };

/**
 * 偽の gh。Project の問い合わせには、隣の github.json の状態で、GitHub と gh と同じ形で答える（owner が無ければ終了コード 0 で
 * repositoryOwner が null。番号が無ければ data と errors を出して終了コード 1）。状態更新の投稿には作った時刻で答え、
 * post.json に失敗の文があれば errors を出して終了コード 1 にする。状態更新の一覧の問い合わせには、updates.json のページで
 * 答える（文なら errors を出して終了コード 1。connection ならそのまま）。呼び出しの引数は calls.json に残す。知らない呼び出しは
 * 失敗にする
 */
const FAKE_GH = `const fs = require("node:fs");
const cp = require("node:child_process");
const { syncBuiltinESMExports } = require("node:module");
const path = require("node:path");
const read = (name) => JSON.parse(fs.readFileSync(path.join(__dirname, name), "utf8"));
const logFile = path.join(__dirname, "calls.json");
const ok = (data) => ({ status: 0, stdout: JSON.stringify({ data }), stderr: "" });
const failed = (data, message) => ({
  status: 1,
  stdout: JSON.stringify({ data, errors: [{ type: "NOT_FOUND", message }] }),
  stderr: "gh: " + message + "\\n",
});
const answer = (args) => {
  fs.writeFileSync(logFile, JSON.stringify([...read("calls.json"), args]));
  const query = args[0] === "api" && args[1] === "graphql" && args[2] === "-f" ? args[3] : "";
  if (query.startsWith("query=mutation") && query.includes("createProjectV2StatusUpdate")) {
    const error = read("post.json");
    if (error) return failed({ createProjectV2StatusUpdate: null }, error);
    return ok({ createProjectV2StatusUpdate: { statusUpdate: { createdAt: "2026-12-13T00:00:00Z" } } });
  }
  if (query.startsWith("query=query") && query.includes("statusUpdates(")) {
    const pages = read("updates.json");
    if (typeof pages === "string") return failed({ node: null }, pages);
    if (!Array.isArray(pages)) return ok({ node: { statusUpdates: pages.connection } });
    const after = args.find((a) => a.startsWith("after="));
    const index = after ? Number(after.slice("after=".length)) : 0;
    const hasNextPage = index + 1 < pages.length;
    const pageInfo = { hasNextPage, endCursor: hasNextPage ? String(index + 1) : null };
    return ok({ node: { statusUpdates: { pageInfo, nodes: pages[index] } } });
  }
  if (query.startsWith("query=query") && query.includes("projectV2(number: $number)")) {
    const github = read("github.json");
    if (github.missing === "owner") return ok({ repositoryOwner: null });
    const number = args[args.indexOf("-F") + 1].slice("number=".length);
    if (github.missing === "number")
      return failed({ repositoryOwner: { projectV2: null } }, "Could not resolve to a ProjectV2 with the number " + number + ".");
    return ok({ repositoryOwner: { projectV2: github.projectV2 } });
  }
  throw new Error("偽の gh が知らない呼び出し: " + args.join(" "));
};
const { execFileSync, spawnSync } = cp;
cp.spawnSync = (cmd, args, options) => (cmd === "gh" ? answer(args) : spawnSync(cmd, args, options));
cp.execFileSync = (cmd, args, options) => {
  if (cmd !== "gh") return execFileSync(cmd, args, options);
  const r = answer(args);
  if (r.status !== 0) throw Object.assign(new Error(r.stderr), { status: r.status, stdout: r.stdout });
  return r.stdout;
};
syncBuiltinESMExports();
`;

/**
 * 偽の gh が答える GitHub の状態（状態更新の一覧と、投稿の失敗の文（null なら成功））で、一時的なディレクトリを受け取って
 * 引数を返す args の引数で実行する。outside なら、kit.config.json の無い一時的なディレクトリで実行する。結果と、gh の呼び出しの
 * 引数を返す
 */
const runScript = (
  github: GitHub,
  args: (dir: string) => string[],
  {
    updates = [],
    postError = null,
    outside = false,
  }: { updates?: Updates; postError?: string | null; outside?: boolean } = {},
) => {
  const dir = mkdtempSync(join(tmpdir(), "project-"));
  try {
    const fake = join(dir, "fake-gh.cjs");
    writeFileSync(fake, FAKE_GH);
    writeFileSync(join(dir, "calls.json"), "[]");
    writeFileSync(join(dir, "github.json"), JSON.stringify(github));
    writeFileSync(join(dir, "post.json"), JSON.stringify(postError));
    writeFileSync(join(dir, "updates.json"), JSON.stringify(updates));
    const r = spawnSync("node", ["--require", fake, SCRIPT, ...args(dir)], {
      encoding: "utf8",
      ...(outside ? { cwd: dir } : {}),
    });
    const calls = parseCalls(readFileSync(join(dir, "calls.json"), "utf8"));
    return { status: r.status, stdout: r.stdout, stderr: r.stderr, calls };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

/** --status-update を、渡すファイルの中身（null ならファイルを作らない）と、投稿の失敗の文（null なら成功）で実行する */
const run = (github: GitHub, text: string | null, postError: string | null = null) =>
  runScript(
    github,
    (dir) => {
      const file = join(dir, "summary.md");
      if (text !== null) writeFileSync(file, text);
      return ["--status-update", file];
    },
    { postError },
  );

/** --review-due（args で引数を替えられる）を、状態更新の一覧で実行する */
const runReviewDue = (github: GitHub, updates: Updates, args = ["--review-due"]) =>
  runScript(github, () => args, { updates });

const PROJECT = { projectV2: { id: "PVT_test", url: "https://github.com/users/someone/projects/9" } };

test("ファイルの中身（前後の空白を除く）を、kit.config.json の Project の状態更新に投稿する", () => {
  const body = "## 振り返り（2026-12-13）\n\n- マージした PR: 3\n- 「引用符」や $変数、`コード` もそのまま";
  const r = run(PROJECT, `\n${body}\n\n`);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.calls.length, 2);
  const [lookup, post] = r.calls;
  // Project は owner と番号で探し、見つけた id に投稿する。値は変数で渡す（問い合わせの文に埋め込まない）
  assert.deepEqual(lookup?.slice(4), ["-f", `owner=${project.owner}`, "-F", `number=${project.number}`]);
  assert.deepEqual(post?.slice(4), ["-f", `project=${PROJECT.projectV2.id}`, "-f", `body=${body}`]);
  assert.match(
    r.stdout,
    /Project の状態更新に投稿しました（2026-12-13T00:00:00Z）: https:\/\/github\.com\/users\/someone\/projects\/9/,
  );
});

test("Project が見つからなければ（owner が無い・その番号の Project が無い）、案内を出し、投稿せずに止める", () => {
  for (const missing of ["owner", "number"] as const) {
    const r = run({ missing }, "要約");
    assert.equal(r.status, 1, missing);
    assert.match(r.stderr, new RegExp(`Project（${project.owner} の ${project.number}）が見つかりません`), missing);
    assert.doesNotMatch(r.stderr, /at .+\.mjs:\d+/, `${missing}: スタックトレースを出さない`);
    assert.equal(r.calls.length, 1, missing);
  }
});

test("投稿が GitHub に断られたら、gh の誤りの文を添えて止める", () => {
  const r = run(PROJECT, "要約", "Resource not accessible by integration");
  assert.equal(r.status, 1);
  assert.match(r.stderr, /状態更新に投稿できませんでした（gh: Resource not accessible by integration）/);
  assert.doesNotMatch(r.stdout, /投稿しました/);
});

test("ファイルが無い・空（空白だけ）なら、GitHub に問い合わせずに止める", () => {
  for (const text of [null, "", " \n\n"]) {
    const r = run(PROJECT, text);
    assert.equal(r.status, 1, JSON.stringify(text));
    assert.match(r.stderr, text === null ? /を読めません/ : /が空です/);
    assert.deepEqual(r.calls, [], JSON.stringify(text));
  }
});

test("--status-update とファイルの 1 つのほかの使い方は、使い方を出して止める", () => {
  for (const args of [[], ["--status-update"], ["--other", "a.md"], ["--status-update", "a.md", "b.md"]]) {
    const r = spawnSync("node", [SCRIPT, ...args], { encoding: "utf8" });
    assert.equal(r.status, 1, args.join(" "));
    assert.match(r.stderr, /使い方: node kit\/project\.mjs --status-update <ファイル>/, args.join(" "));
  }
});

// ---------- 振り返りの時期（--review-due） ----------

const DAY = 24 * 60 * 60 * 1000;
const NOW = new Date("2027-01-12T08:28:32Z");
/** NOW から ms だけ前の時刻（GitHub の createdAt と同じ形） */
const before = (ms: number) => new Date(NOW.getTime() - ms).toISOString().replace(/\.\d{3}Z$/, "Z");
const review = (createdAt: string) => ({
  createdAt,
  body: `## 振り返り（${createdAt.slice(0, 10)}、/process-review）\n\n- 数字`,
});

test("「## 振り返り」で始まる状態更新の最新が、30 日ちょうど前なら時期が来た（0）", () => {
  assert.equal(reviewDue([review(before(30 * DAY))], NOW).code, 0);
  assert.equal(reviewDue([review(before(45 * DAY))], NOW).code, 0);
});

test("最新の振り返りが 30 日より新しければ、まだ（1）。29 日前も、30 日に 1 秒足りないときも", () => {
  assert.equal(reviewDue([review(before(29 * DAY))], NOW).code, 1);
  assert.equal(reviewDue([review(before(30 * DAY - 1000))], NOW).code, 1);
  assert.equal(reviewDue([review(before(0))], NOW).code, 1);
});

test("振り返りが 1 つも無ければ時期が来た（0）。状態更新が無いときも、「## 振り返り」で始まらないものだけのときも", () => {
  assert.equal(reviewDue([], NOW).code, 0);
  const others = [
    { createdAt: before(DAY), body: "## 今週の状況\n\n順調" },
    { createdAt: before(DAY), body: "振り返り（見出しでない）" },
    { createdAt: before(DAY), body: "前置き\n\n## 振り返り（2027-01-11）" },
    { createdAt: before(DAY), body: "# 振り返り（2027-01-11）" },
    // 本文の無い状態更新（Status だけを付けたもの）
    { createdAt: before(DAY), body: null },
  ];
  assert.equal(reviewDue(others, NOW).code, 0);
});

test("振り返りが複数あれば、並びによらず最新のもので決める", () => {
  const old = review(before(40 * DAY));
  const recent = review(before(10 * DAY));
  assert.equal(reviewDue([old, recent], NOW).code, 1);
  assert.equal(reviewDue([recent, old], NOW).code, 1);
  // 振り返りでない新しい状態更新は、間隔を縮めない
  assert.equal(reviewDue([{ createdAt: before(DAY), body: "## 今週の状況" }, old], NOW).code, 0);
});

test("数字を出すコマンドは、全体に変異を当てた振り返りが 90 日以内に無ければ --mutation つき。1 度も無いときも付ける", () => {
  /** 本物の計測の行（数はどちらも 2 桁以上） */
  const { lines } = mutationLines(
    ["--mutation"],
    { paths: ["src/"], extensions: [".ts"], command: "mutate" },
    [],
    Array.from({ length: 26 }, (_, i) => `src/${i}.ts`),
    () => "",
    () => "src/1.ts:1:1 a → b\n".repeat(271),
    () => 0,
  );
  const [line = ""] = lines;
  const measured = (ms: number) => ({ createdAt: before(ms), body: `## 振り返り\n\n${line}` });
  const plain = review(before(30 * DAY));
  const whole = /node kit\/metrics\.mjs --mutation で出す（.*裏で/;
  const usual = /node kit\/metrics\.mjs で出す$/;
  assert.match(reviewDue([], NOW).reason, whole);
  assert.match(reviewDue([plain], NOW).reason, whole);
  assert.match(reviewDue([measured(90 * DAY), plain], NOW).reason, whole);
  assert.match(reviewDue([measured(90 * DAY - 1000), plain], NOW).reason, usual);
  assert.match(reviewDue([plain, measured(DAY)], NOW).reason, usual, "時期の前に人が始めたときも、同じコマンドを使う");
  const mention = "- 案: 前回の計測で生き残った変異: 3 件へのテストを足す\n- 案: 「" + line + "」を減らす";
  const planned = { createdAt: before(30 * DAY), body: `## 振り返り\n\n${mention}` };
  assert.match(reviewDue([planned], NOW).reason, whole, "計測の行でなければ、数えたことにしない");
  const other = { createdAt: before(DAY), body: `## 今週の状況\n\n${line}` };
  assert.match(reviewDue([other, plain], NOW).reason, whole, "振り返りでない状態更新は見ない");
});

test("状態更新の一覧の形が違えば、調べられなかった（2）", () => {
  for (const broken of [
    null,
    {},
    [null],
    [{ body: "## 振り返り" }],
    [{ createdAt: 1, body: "## 振り返り" }],
    [{ createdAt: "いつか", body: "## 振り返り" }],
    [{ createdAt: before(DAY), body: 3 }],
    [review(before(DAY)), "## 振り返り"],
  ]) {
    assert.equal(reviewDue(broken, NOW).code, 2, JSON.stringify(broken));
  }
});

/** 今（スクリプトを動かす時刻）から days 日前の振り返り */
const reviewDaysAgo = (days: number) => {
  const createdAt = new Date(Date.now() - days * DAY).toISOString();
  return { createdAt, body: `## 振り返り（${createdAt.slice(0, 10)}、/process-review）` };
};

test("--review-due は、Project の状態更新を読み、時期が来ていれば 0、まだなら 1 で終わる。理由を出す", () => {
  const due = runReviewDue(PROJECT, [[reviewDaysAgo(40)]]);
  assert.equal(due.status, 0, due.stderr);
  assert.match(due.stdout, /振り返り/);
  const notDue = runReviewDue(PROJECT, [[reviewDaysAgo(1)]]);
  assert.equal(notDue.status, 1, notDue.stderr);
  assert.match(notDue.stdout, /振り返り/);
  assert.equal(runReviewDue(PROJECT, [[]]).status, 0);
  // kit.config.json の Project を探し、見つけた id の状態更新を、値を変数で渡して読む
  const [lookup, read] = notDue.calls;
  assert.deepEqual(lookup?.slice(4), ["-f", `owner=${project.owner}`, "-F", `number=${project.number}`]);
  assert.ok(read?.includes(`project=${PROJECT.projectV2.id}`), JSON.stringify(read));
});

test("--review-due は、状態更新の一覧の次のページも読む", () => {
  // 1 ページ目は振り返りでないものだけ、2 ページ目に新しい振り返りがある
  const r = runReviewDue(PROJECT, [
    [{ createdAt: new Date().toISOString(), body: "## 今週の状況" }],
    [reviewDaysAgo(1)],
  ]);
  assert.equal(r.status, 1, r.stdout);
  assert.equal(r.calls.length, 3);
  assert.ok(r.calls[2]?.includes("after=1"), JSON.stringify(r.calls[2]));
});

test("--review-due は、調べられなければ（Project が無い・状態更新を読めない・使い方が違う）2 で終わる", () => {
  for (const missing of ["owner", "number"] as const) {
    const r = runReviewDue({ missing }, [[]]);
    assert.equal(r.status, 2, missing);
    assert.match(r.stderr, /が見つかりません/, missing);
  }
  const refused = runReviewDue(PROJECT, "Resource not accessible by integration");
  assert.equal(refused.status, 2);
  assert.match(refused.stderr, /状態更新を読めませんでした（gh: Resource not accessible by integration）/);
  const usage = runReviewDue(PROJECT, [[]], ["--review-due", "extra"]);
  assert.equal(usage.status, 2);
  assert.match(usage.stderr, /使い方: .*node kit\/project\.mjs --review-due/);
  assert.deepEqual(usage.calls, []);
});

test("--review-due は、kit.config.json を読めないときと、状態更新の答えの形が違うときも 2 で終わる（「まだ」の 1 と取り違えない）", () => {
  const noConfig = runScript(PROJECT, () => ["--review-due"], { outside: true });
  assert.equal(noConfig.status, 2, noConfig.stderr);
  assert.match(noConfig.stderr, /kit\.config\.json を読めません/);
  assert.doesNotMatch(noConfig.stderr, /at .+\.mjs:\d+/, "スタックトレースを出さない");
  assert.deepEqual(noConfig.calls, []);
  for (const connection of [
    {},
    { pageInfo: { hasNextPage: false, endCursor: null } },
    { pageInfo: { hasNextPage: false, endCursor: null }, nodes: "一覧でない" },
    { nodes: [] },
    // 次のページがあるのに、続きを読む位置が無い（読み切れない）
    { pageInfo: { hasNextPage: true, endCursor: null }, nodes: [] },
  ]) {
    const r = runReviewDue(PROJECT, { connection });
    assert.equal(r.status, 2, `${JSON.stringify(connection)}: ${r.stderr}`);
    assert.match(r.stderr, /状態更新を読めませんでした/, JSON.stringify(connection));
  }
});

// ---------- 許可の確認（.claude/settings.json の permissions.allow） ----------

/** .claude/settings.json の permissions.allow の Bash の規則のうち、command に当たるもの（規則の * は任意の文字の並び） */
const allowedBy = (command: string): unknown[] => {
  const settings: unknown = JSON.parse(readFileSync(new URL("../.claude/settings.json", import.meta.url), "utf8"));
  const permissions = isRecord(settings) ? settings["permissions"] : undefined;
  const allow = isRecord(permissions) ? permissions["allow"] : undefined;
  if (!Array.isArray(allow)) throw new Error(".claude/settings.json に permissions.allow がありません");
  const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return allow.filter((rule) => {
    const pattern = typeof rule === "string" ? /^Bash\((.*)\)$/s.exec(rule)?.[1] : undefined;
    return pattern !== undefined && new RegExp(`^${pattern.split("*").map(escape).join(".*")}$`, "s").test(command);
  });
};

test("--review-due は許可の確認なしで動き（allow に当たる）、状態更新を書き込む --status-update は allow に当たらない", () => {
  // /issue-run と /issue-loop の最後に毎回動く、読むだけのコマンド。人の決定（#146）で、この形のまま allow に入れる
  assert.deepEqual(allowedBy("node kit/project.mjs --review-due"), ["Bash(node kit/project.mjs --review-due)"]);
  // --review-due が出すコマンドは、どちらも人の承認を待たずに動く（#194）
  for (const updates of [
    [],
    [{ createdAt: before(DAY), body: "## 振り返り\n\n- 対象の全体（1 ファイル）で生き残った変異: 0（0 分）" }],
  ]) {
    const command = /node kit\/metrics\.mjs(?: --mutation)?/.exec(reviewDue(updates, NOW).reason)?.[0] ?? "";
    assert.deepEqual(allowedBy(command), [`Bash(${command})`]);
  }
  // node kit/project.mjs * のような広い形を allow に入れると、ここで落ちる
  assert.deepEqual(allowedBy("node kit/project.mjs --status-update status.md"), []);
});

test("/issue-run の最後で、解説と振り返りのスキルのファイルを読み、振り返りは時期（--review-due が 0）のときだけ行う。/issue-loop もそれを行う", () => {
  const skill = (name: string) =>
    readFileSync(new URL(`../.claude/skills/${name}/SKILL.md`, import.meta.url), "utf8").split("\n");
  // 人だけが始めるスキル（disable-model-invocation）は Claude Code の一覧に出ないので、スキルの有無ではなくファイルの有無で決める
  const last = skill("issue-run")
    .filter((line) => /^\d+\. /.test(line))
    .at(-1);
  assert.equal(
    last,
    "9. `.claude/skills/` に explain-changes/SKILL.md、process-review/SKILL.md があれば、この順に読んで行う",
  );
  assert.ok(skill("issue-loop").some((line) => line.includes("`/issue-run` の 9 を行う")));
  const review = skill("process-review");
  const condition = review.indexOf(
    "ほかのスキルから読んだら、`node kit/project.mjs --review-due` が 0 のときだけ行う。",
  );
  assert.ok(
    condition > 0 && condition < review.findIndex((line) => line.startsWith("1. ")),
    "手順の前に時期を確かめる",
  );
});

test("振り返りの時期の理由には、前回から何日たったか、調べられなかったことを書く", () => {
  assert.match(reviewDue([review(before(45 * DAY))], NOW).reason, /（45 日前）/);
  assert.deepEqual(reviewDue(null, NOW), {
    code: 2,
    reason: "Project の状態更新の形が違い、前回の振り返りを調べられなかった",
  });
});

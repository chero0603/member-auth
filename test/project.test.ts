// Project の状態更新に投稿するスクリプト（kit/project.mjs --status-update）が、ファイルの中身を、kit.config.json の Project に
// 投稿するか。GitHub に届かないよう、node --require で先に読み込むファイルから child_process の gh の呼び出しを偽物に差し替え、
// 呼び出しを一時的なファイルに残す（test/project-status.test.ts と同じ）
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { parseKitConfig } from "../kit/config.ts";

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
 * 偽の gh。Project の問い合わせには、隣の github.json の状態で、GitHub と gh と同じ形で答える（owner が無ければ終了コード 0 で
 * repositoryOwner が null。番号が無ければ data と errors を出して終了コード 1）。状態更新の投稿には作った時刻で答え、
 * post.json に失敗の文があれば errors を出して終了コード 1 にする。呼び出しの引数は calls.json に残す。知らない呼び出しは失敗にする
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
 * GitHub の状態と、渡すファイルの中身（null ならファイルを作らない）、投稿の失敗の文（null なら成功）で実行する。結果と、
 * gh の呼び出しの引数を返す
 */
const run = (github: GitHub, text: string | null, postError: string | null = null) => {
  const dir = mkdtempSync(join(tmpdir(), "project-"));
  try {
    const fake = join(dir, "fake-gh.cjs");
    writeFileSync(fake, FAKE_GH);
    writeFileSync(join(dir, "calls.json"), "[]");
    writeFileSync(join(dir, "github.json"), JSON.stringify(github));
    writeFileSync(join(dir, "post.json"), JSON.stringify(postError));
    const file = join(dir, "summary.md");
    if (text !== null) writeFileSync(file, text);
    const r = spawnSync("node", ["--require", fake, SCRIPT, "--status-update", file], { encoding: "utf8" });
    const calls = parseCalls(readFileSync(join(dir, "calls.json"), "utf8"));
    return { status: r.status, stdout: r.stdout, stderr: r.stderr, calls };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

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

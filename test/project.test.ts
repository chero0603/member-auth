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

/**
 * 偽の gh。Project の問い合わせには、隣の project.json の値（null なら Project が無い）で答え、状態更新の投稿には作った時刻で
 * 答える。呼び出しの引数は calls.json に残す。知らない呼び出しは失敗にする
 */
const FAKE_GH = `const fs = require("node:fs");
const cp = require("node:child_process");
const { syncBuiltinESMExports } = require("node:module");
const path = require("node:path");
const logFile = path.join(__dirname, "calls.json");
const answer = (args) => {
  fs.writeFileSync(logFile, JSON.stringify([...JSON.parse(fs.readFileSync(logFile, "utf8")), args]));
  const query = args[0] === "api" && args[1] === "graphql" && args[2] === "-f" ? args[3] : "";
  if (query.startsWith("query=mutation") && query.includes("createProjectV2StatusUpdate"))
    return JSON.stringify({ data: { createProjectV2StatusUpdate: { statusUpdate: { createdAt: "2026-12-13T00:00:00Z" } } } });
  if (query.startsWith("query=query") && query.includes("projectV2(number: $number)")) {
    const projectV2 = JSON.parse(fs.readFileSync(path.join(__dirname, "project.json"), "utf8"));
    return JSON.stringify({ data: { repositoryOwner: projectV2 ? { projectV2 } : {} } });
  }
  throw new Error("偽の gh が知らない呼び出し: " + args.join(" "));
};
const { execFileSync } = cp;
cp.execFileSync = (cmd, args, options) => (cmd === "gh" ? answer(args) : execFileSync(cmd, args, options));
syncBuiltinESMExports();
`;

/** Project（null なら無い）と、渡すファイルの中身（null ならファイルを作らない）で実行する。結果と、gh の呼び出しの引数を返す */
const run = (projectV2: { id: string; url: string } | null, text: string | null) => {
  const dir = mkdtempSync(join(tmpdir(), "project-"));
  try {
    const fake = join(dir, "fake-gh.cjs");
    writeFileSync(fake, FAKE_GH);
    writeFileSync(join(dir, "calls.json"), "[]");
    writeFileSync(join(dir, "project.json"), JSON.stringify(projectV2));
    const file = join(dir, "summary.md");
    if (text !== null) writeFileSync(file, text);
    const r = spawnSync("node", ["--require", fake, SCRIPT, "--status-update", file], { encoding: "utf8" });
    const calls = parseCalls(readFileSync(join(dir, "calls.json"), "utf8"));
    return { status: r.status, stdout: r.stdout, stderr: r.stderr, calls };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

const PROJECT = { id: "PVT_test", url: "https://github.com/users/someone/projects/9" };

test("ファイルの中身（前後の空白を除く）を、kit.config.json の Project の状態更新に投稿する", () => {
  const body = "## 振り返り（2026-12-13）\n\n- マージした PR: 3\n- 「引用符」や $変数、`コード` もそのまま";
  const r = run(PROJECT, `\n${body}\n\n`);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.calls.length, 2);
  const [lookup, post] = r.calls;
  // Project は owner と番号で探し、見つけた id に投稿する。値は変数で渡す（問い合わせの文に埋め込まない）
  assert.deepEqual(lookup?.slice(4), ["-f", `owner=${project.owner}`, "-F", `number=${project.number}`]);
  assert.deepEqual(post?.slice(4), ["-f", `project=${PROJECT.id}`, "-f", `body=${body}`]);
  assert.match(
    r.stdout,
    /Project の状態更新に投稿しました（2026-12-13T00:00:00Z）: https:\/\/github\.com\/users\/someone\/projects\/9/,
  );
});

test("Project が見つからなければ、投稿せずに止める", () => {
  const r = run(null, "要約");
  assert.equal(r.status, 1);
  assert.match(r.stderr, /Project（.+ の \d+）が見つかりません/);
  assert.equal(r.calls.length, 1);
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

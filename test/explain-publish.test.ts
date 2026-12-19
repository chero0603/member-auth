// 人向けの解説を、マージした PR が閉じた Issue の artifact に出すスクリプト（kit/explain-publish.mjs）の振る舞い（#294）。
// GitHub に届かないよう、node --require で先に読み込むファイルから child_process の gh の呼び出しを偽物に差し替え、PR・Issue の
// artifact・PR のコメントを一時的なファイルで持たせて実行する（test/project-status.test.ts と同じやり方）
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(new URL("../kit/explain-publish.mjs", import.meta.url));
const NAME = "変更の解説";
const issueUrl = (n: number) => `https://github.com/o/r/issues/${n}`;

/**
 * 偽の gh。隣の状態のファイル（gh の版、PR が閉じる Issue、Issue ごとの artifact、PR のコメント）を読み、スクリプトが使う
 * 呼び出しにだけ答える。呼び出しは calls に残す（--body-file は、渡されたファイルの中身に置き換えて残す）。知らない呼び出しは失敗
 */
const FAKE_GH = `const fs = require("node:fs");
const cp = require("node:child_process");
const { syncBuiltinESMExports } = require("node:module");
const file = require("node:path").join(__dirname, "state.json");
const answer = (args) => {
  const state = JSON.parse(fs.readFileSync(file, "utf8"));
  const save = () => fs.writeFileSync(file, JSON.stringify(state));
  const value = (name) => args[args.indexOf(name) + 1];
  const shown = args.includes("--body-file")
    ? args.map((a, i) => (args[i - 1] === "--body-file" ? "<" + fs.readFileSync(a, "utf8") + ">" : a))
    : args;
  state.calls.push(shown.join(" "));
  save();
  const key = args.slice(0, 3).join(" ");
  if (args[0] === "--version") return "gh version " + state.version + " (2026-12-16)\\nhttps://github.com/cli/cli/releases/tag/v" + state.version + "\\n";
  if (key.startsWith("pr view ")) {
    const issues = state.prs[args[2]];
    if (!issues) throw new Error("no pull requests found");
    // 頼まれた欄（--json）だけを返す。PR のコメントは、comments の「<PR> <本文>」のうち、その PR のもの
    const fields = {
      closingIssuesReferences: issues.map((n) => ({ number: n, url: "https://github.com/o/r/issues/" + n })),
      comments: state.comments.filter((c) => c.startsWith(args[2] + " ")).map((c) => ({ body: c.slice(args[2].length + 1) })),
    };
    return JSON.stringify(Object.fromEntries(value("--json").split(",").map((f) => [f, fields[f]])));
  }
  if (key === "issue artifact list" && value("--json") === "number,name,url")
    return JSON.stringify((state.artifacts[args[3]] ?? []).map(({ number, name, url }) => ({ number, name, url })));
  if (key === "issue artifact create") {
    const list = (state.artifacts[args[3]] ??= []);
    const number = list.length + 1;
    const url = args[3] + "/artifacts/" + number;
    list.push({ number, name: value("--name"), url, body: fs.readFileSync(value("--body-file"), "utf8"), versions: 1 });
    save();
    return url + "\\n";
  }
  if (key === "issue artifact edit") {
    const artifact = state.artifacts[args[3]].find((a) => a.number === Number(args[4]));
    artifact.body = fs.readFileSync(value("--body-file"), "utf8");
    artifact.versions += 1;
    save();
    return artifact.url + "\\n";
  }
  if (key.startsWith("pr comment ")) {
    state.comments.push(args[2] + " " + value("--body"));
    save();
    return "";
  }
  throw new Error("偽の gh が知らない呼び出し: " + args.join(" "));
};
const { execFileSync, spawnSync } = cp;
cp.execFileSync = (cmd, args, options) => (cmd === "gh" ? answer(args) : execFileSync(cmd, args, options));
cp.spawnSync = (cmd, args, options) => {
  if (cmd !== "gh") return spawnSync(cmd, args, options);
  try {
    return { status: 0, stdout: answer(args), stderr: "" };
  } catch (e) {
    return { status: 1, stdout: "", stderr: e.message };
  }
};
syncBuiltinESMExports();
`;

type Artifact = { number: number; name: string; url: string; body?: string; versions?: number };
type State = {
  version: string;
  prs: Record<string, number[]>;
  artifacts: Record<string, Artifact[]>;
  comments: string[];
  calls: string[];
};

/** Issue（番号）の artifact（無ければ空） */
const on = (state: State, issue: number): Artifact[] => state.artifacts[issueUrl(issue)] ?? [];

/** 偽の gh が書いた状態のファイルの中身が、State の形か */
const isState = (value: unknown): value is State =>
  typeof value === "object" &&
  value !== null &&
  "calls" in value &&
  Array.isArray(value.calls) &&
  "comments" in value &&
  Array.isArray(value.comments) &&
  "artifacts" in value &&
  typeof value.artifacts === "object";

/** state で、スクリプトを args で実行する（"<解説>" は、中身が body の一時的な Markdown のファイルのパスに置き換える） */
const run = (
  state: Omit<State, "calls" | "comments"> & { comments?: string[] },
  args: string[],
  body = "# 解説\n\n```mermaid\nflowchart LR\n  a --> b\n```\n",
) => {
  const dir = mkdtempSync(join(tmpdir(), "explain-publish-"));
  try {
    const fake = join(dir, "fake-gh.cjs");
    writeFileSync(fake, FAKE_GH);
    const statePath = join(dir, "state.json");
    writeFileSync(statePath, JSON.stringify({ comments: [], ...state, calls: [] }));
    const doc = join(dir, "explain.md");
    writeFileSync(doc, body);
    const r = spawnSync("node", ["--require", fake, SCRIPT, ...args.map((a) => (a === "<解説>" ? doc : a))], {
      encoding: "utf8",
    });
    const after: unknown = JSON.parse(readFileSync(statePath, "utf8"));
    assert.ok(isState(after), "偽の gh の状態のファイルの形");
    return { status: r.status, stdout: r.stdout, stderr: r.stderr, after };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

test("gh が 2.103.0 より古ければ、Issue にも PR にも書かずに止まり、人に gh の更新を頼む", () => {
  for (const version of ["2.102.9", "2.96.0", "1.200.0"]) {
    const r = run({ version, prs: { 300: [294] }, artifacts: {} }, ["<解説>", "300"]);
    assert.equal(r.status, 1, version);
    assert.match(r.stderr, /2\.103\.0/);
    assert.match(r.stderr, /人に gh の更新を頼んで/);
    assert.deepEqual(r.after.calls, ["--version"], "版を確かめる前に、ほかの呼び出しをしない");
  }
});

test("初めて出すときは、PR が閉じた Issue に「変更の解説」の名前で Markdown を作り、PR に URL をコメントする", () => {
  const body = "# 解説\n\n```mermaid\nflowchart LR\n  前 --> 後\n```\n";
  const r = run({ version: "2.103.0", prs: { 300: [294] }, artifacts: {} }, ["<解説>", "300"], body);
  assert.equal(r.status, 0, r.stderr);
  const url = `${issueUrl(294)}/artifacts/1`;
  assert.deepEqual(on(r.after, 294), [{ number: 1, name: NAME, url, body, versions: 1 }]);
  assert.deepEqual(r.after.comments, [`300 変更の解説: ${url}`]);
  assert.match(r.stdout, new RegExp(`${url}$`, "m"));
});

test("同じ名前の artifact があれば、作らずに中身を置き換え（版が重なる）、URL をもうコメントした PR にはコメントしない", () => {
  const existing = [
    { number: 1, name: "ほかの資料", url: `${issueUrl(294)}/artifacts/1`, body: "x", versions: 1 },
    { number: 2, name: NAME, url: `${issueUrl(294)}/artifacts/2`, body: "前の解説", versions: 1 },
  ];
  const comments = [`300 ${NAME}: ${issueUrl(294)}/artifacts/2`];
  const r = run({ version: "2.108.0", prs: { 300: [294] }, artifacts: { [issueUrl(294)]: existing }, comments }, [
    "<解説>",
    "300",
  ]);
  assert.equal(r.status, 0, r.stderr);
  const [other, explain, ...rest] = on(r.after, 294);
  assert.deepEqual(rest, [], "作らない");
  assert.deepEqual(other, existing[0], "ほかの名前のものは触らない");
  assert.equal(explain?.versions, 2);
  assert.match(explain?.body ?? "", /^# 解説/);
  assert.deepEqual(r.after.comments, comments);
  assert.match(r.stdout, /artifacts\/2$/m);
});

test("複数の PR を 1 本にまとめるときは、閉じる Issue ごとに 1 つずつ出し、それを閉じる PR にコメントする", () => {
  const r = run({ version: "2.103.0", prs: { 300: [294], 301: [294], 302: [295] }, artifacts: {} }, [
    "<解説>",
    "300",
    "301",
    "302",
  ]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(on(r.after, 294).length, 1, "同じ Issue には 1 つだけ");
  assert.equal(on(r.after, 295).length, 1);
  assert.deepEqual(r.after.comments.sort(), [
    `300 変更の解説: ${issueUrl(294)}/artifacts/1`,
    `301 変更の解説: ${issueUrl(294)}/artifacts/1`,
    `302 変更の解説: ${issueUrl(295)}/artifacts/1`,
  ]);
});

test("PR が Issue を閉じないか、PR が無いときは、どの Issue にも書かずに止まる", () => {
  for (const prs of [{ 300: [] }, {}]) {
    const r = run({ version: "2.108.0", prs, artifacts: {} }, ["<解説>", "300"]);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /\b300\b/);
    assert.ok(
      !r.after.calls.some((c) => c.startsWith("issue artifact") || c.startsWith("pr comment")),
      r.after.calls.join("\n"),
    );
  }
});

test("使い方の誤り（引数が足りない、ファイルが無いか空、PR 番号が数字でない）は、gh を呼ばずに止まる", () => {
  for (const [args, body] of [
    [[], undefined],
    [["<解説>"], undefined],
    [["/no/such/file.md", "300"], undefined],
    [["<解説>", "300"], ""],
    [["<解説>", "#300"], undefined],
  ] as const) {
    const r = run({ version: "2.108.0", prs: { 300: [294] }, artifacts: {} }, [...args], body);
    assert.equal(r.status, 1, JSON.stringify(args));
    assert.match(r.stderr, /使い方|ファイル/);
    assert.deepEqual(r.after.calls, []);
  }
});

test("図（```mermaid のブロック）が 1 つも無い解説は、gh を呼ばずに止まる（図は Mermaid で 1 つ以上）", () => {
  for (const body of ["# 解説\n\n文だけ\n", "# 解説\n\n```\nflowchart LR\n```\n", "# 解説\n\n```js\nmermaid\n```\n"]) {
    const r = run({ version: "2.108.0", prs: { 300: [294] }, artifacts: {} }, ["<解説>", "300"], body);
    assert.equal(r.status, 1, body);
    assert.match(r.stderr, /mermaid/);
    assert.deepEqual(r.after.calls, []);
  }
});

test("作った後に PR へのコメントが途中で失敗しても、もう一度出せば、URL のコメントがまだ無い PR にだけコメントする", () => {
  // 1 回目: #294 に作り、#300 にはコメントできたが、#301 へのコメントで失敗した後の状態
  const url = `${issueUrl(294)}/artifacts/1`;
  const r = run(
    {
      version: "2.108.0",
      prs: { 300: [294], 301: [294] },
      artifacts: { [issueUrl(294)]: [{ number: 1, name: NAME, url, body: "前の解説", versions: 1 }] },
      comments: [`300 ${NAME}: ${url}`],
    },
    ["<解説>", "300", "301"],
  );
  assert.equal(r.status, 0, r.stderr);
  assert.equal(on(r.after, 294).length, 1, "作らずに置き換える");
  assert.deepEqual(r.after.comments, [`300 ${NAME}: ${url}`, `301 ${NAME}: ${url}`]);
});

test("コメント済みとみなすのは同じ URL があるときだけで、/artifacts/1 を /artifacts/10 などの別の URL と取り違えない（#300）", () => {
  const url = `${issueUrl(294)}/artifacts/1`;
  const state = (comment: string) => ({
    version: "2.108.0",
    prs: { 300: [294] },
    artifacts: { [issueUrl(294)]: [{ number: 1, name: NAME, url, body: "前の解説", versions: 1 }] },
    comments: [`300 ${comment}`],
  });
  // 後ろに英数字か / が続くのは別の URL なので、まだコメントしていない
  for (const other of [`資料: ${url}0`, `資料: ${url}a`, `資料: ${url}Z`, `資料: ${url}/files`]) {
    const r = run(state(other), ["<解説>", "300"]);
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(r.after.comments, [`300 ${other}`, `300 ${NAME}: ${url}`], other);
  }
  // 同じ URL をリンクや強調で囲んだ場合も、句点が続く場合もコメント済み
  for (const same of [`[解説](${url})`, `_${url}_`, `解説は ${url}。`]) {
    const r = run(state(same), ["<解説>", "300"]);
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(r.after.comments, [`300 ${same}`], same);
  }
});

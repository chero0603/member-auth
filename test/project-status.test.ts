// Issue の Status を動かすスクリプト（kit/project-status.mjs）が、sub-issue に着手したときに親の Status も合わせるか、
// Project に入っていない Issue に値を付けるときに Project に入れるか。
// GitHub に届かないよう、node --require で先に読み込むファイルから child_process の gh の呼び出しを偽物に差し替え、Issue と
// Project の状態を一時的なファイルで持たせて実行する（PATH や sh を使わないので、どの OS でも node だけで動く）
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { projectIssues, readyIssues } from "../kit/project.ts";

const SCRIPT = fileURLToPath(new URL("../kit/project-status.mjs", import.meta.url));

/**
 * 偽の gh（node --require で先に読み込む）。隣の状態のファイル（Issue 番号ごとの Status・親・Project に入っているか）を読み、
 * スクリプトが使う呼び出しにだけ答える。item-edit は Status を書き換え、動かした項目と選択肢を edits に残す。知らない呼び出しは
 * 失敗にする。execFileSync と spawnSync の gh の呼び出しだけを差し替え、ほかの呼び出しは本物に回す
 */
const FAKE_GH = `const fs = require("node:fs");
const cp = require("node:child_process");
const { syncBuiltinESMExports } = require("node:module");
const file = require("node:path").join(__dirname, "state.json");
/** Issue と Project の状態（呼び出しのたびにファイルから読み直す） */
let state;
const issueNode = (number) => {
  const issue = state.issues[number];
  if (!issue) return null;
  const item = { id: "item-" + number, project: { id: "project", number: 2 }, Status: { name: issue.status }, Priority: { name: "low" } };
  return {
    title: "題 " + number,
    state: "OPEN",
    issueType: { name: "Task" },
    parent: issue.parent ? { number: issue.parent } : null,
    projectItems: { nodes: issue.inProject === false ? [] : [item] },
  };
};
const options = (prefix, names) => names.map((name) => ({ id: prefix + name, name }));
/** gh の args への答え（標準出力の文字列）。知らない呼び出しは例外 */
const answer = (args) => {
  state = JSON.parse(fs.readFileSync(file, "utf8"));
  if (args[0] === "api" && args[1] === "graphql") {
    const query = args[3];
    const issue = /issue\\(number: (\\d+)\\)/.exec(query);
    if (issue) return JSON.stringify({ data: { repository: { issue: issueNode(issue[1]) } } });
    else if (/items\\(first:/.test(query)) {
      // Project の項目は 2 件ずつのページで返す（after の値は、そのページの最初の位置）
      const all = Object.entries(state.issues).map(([number, i]) => ({
        Status: { name: i.status },
        Priority: i.priority ? { name: i.priority } : null,
        content: {
          number: Number(number),
          title: "題 " + number,
          state: i.closed ? "CLOSED" : "OPEN",
          repository: { nameWithOwner: "o/r" },
          issueDependenciesSummary: { blockedBy: i.blockedBy ?? 0 },
        },
      }));
      const after = /after: "(\\d+)"/.exec(query);
      const start = after ? Number(after[1]) : 0;
      const end = start + 2;
      const items = { pageInfo: { hasNextPage: end < all.length, endCursor: String(end) }, nodes: all.slice(start, end) };
      return JSON.stringify({ data: { repositoryOwner: { projectV2: { items } } } });
    } else if (/repositoryOwner[\\s\\S]*projectV2\\(number: 2\\)/.test(query))
      return JSON.stringify({ data: { repositoryOwner: { projectV2: { fields: { nodes: [
        { id: "status", name: "Status", options: options("status:", ["Backlog", "Todo", "In progress", "In review", "Done"]) },
        { id: "priority", name: "Priority", options: options("priority:", ["critical", "high", "middle", "low"]) },
        {},
      ] } } } } });
    else throw new Error("偽の gh が知らない問い合わせ");
  } else if (args[0] === "project" && args[1] === "item-edit") {
    const value = (name) => args[args.indexOf(name) + 1];
    const number = value("--id").slice("item-".length);
    const option = value("--single-select-option-id");
    if (option.startsWith("status:")) state.issues[number].status = option.slice("status:".length);
    state.edits.push(number + " " + option);
    fs.writeFileSync(file, JSON.stringify(state));
    return "";
  } else if (args[0] === "repo" && args[1] === "view") {
    return "o/r\\n";
  } else if (args[0] === "project" && args[1] === "item-add") {
    const number = /\\/issues\\/(\\d+)$/.exec(args[args.indexOf("--url") + 1])[1];
    delete state.issues[number].inProject;
    state.edits.push(number + " added");
    fs.writeFileSync(file, JSON.stringify(state));
    return "";
  } else if (args[0] === "api" && /\\/dependencies\\/blocked_by$/.test(args[1])) {
    return JSON.stringify([]);
  } else {
    throw new Error("偽の gh が知らない呼び出し: " + args.join(" "));
  }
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

type Issues = Record<
  number,
  { status: string; parent?: number; inProject?: false; priority?: string; blockedBy?: number; closed?: true }
>;

/** issues の状態で、スクリプトを args で実行する。表示と、実行後の Issue の状態と、動かした項目を返す */
const run = (issues: Issues, ...args: string[]): { stdout: string; after: unknown } => {
  const dir = mkdtempSync(join(tmpdir(), "project-status-"));
  try {
    const fake = join(dir, "fake-gh.cjs");
    writeFileSync(fake, FAKE_GH);
    const statePath = join(dir, "state.json");
    writeFileSync(statePath, JSON.stringify({ issues, edits: [] }));
    const stdout = execFileSync("node", ["--require", fake, SCRIPT, ...args], { encoding: "utf8" });
    const after: unknown = JSON.parse(readFileSync(statePath, "utf8"));
    return { stdout, after };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

/** issues の状態で、スクリプトを args で実行し、終了コードと標準エラーを返す（失敗を確かめるとき） */
const fail = (issues: Issues, ...args: string[]) => {
  const dir = mkdtempSync(join(tmpdir(), "project-status-"));
  try {
    const fake = join(dir, "fake-gh.cjs");
    writeFileSync(fake, FAKE_GH);
    writeFileSync(join(dir, "state.json"), JSON.stringify({ issues, edits: [] }));
    return spawnSync("node", ["--require", fake, SCRIPT, ...args], { encoding: "utf8" });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

test("sub-issue を In progress にしたとき、親が Backlog か Todo なら、親も In progress にして表示する", () => {
  for (const parentStatus of ["Backlog", "Todo"]) {
    const { stdout, after } = run(
      { 88: { status: parentStatus }, 89: { status: "Todo", parent: 88 } },
      "89",
      "In progress",
    );
    assert.deepEqual(
      after,
      {
        issues: { 88: { status: "In progress" }, 89: { status: "In progress", parent: 88 } },
        edits: ["89 status:In progress", "88 status:In progress"],
      },
      parentStatus,
    );
    assert.equal(
      stdout,
      `#89 Status: Todo → In progress\n親の #88 Status: ${parentStatus} → In progress\n`,
      parentStatus,
    );
  }
});

test("親が無い Issue と、親がすでに In progress・In review・Done のときは、親を動かさない", () => {
  const alone = run({ 101: { status: "Todo" } }, "101", "In progress");
  assert.deepEqual(alone.after, { issues: { 101: { status: "In progress" } }, edits: ["101 status:In progress"] });
  assert.equal(alone.stdout, "#101 Status: Todo → In progress\n");

  for (const parentStatus of ["In progress", "In review", "Done"]) {
    const { stdout, after } = run(
      { 88: { status: parentStatus }, 92: { status: "Todo", parent: 88 } },
      "92",
      "In progress",
    );
    assert.deepEqual(
      after,
      {
        issues: { 88: { status: parentStatus }, 92: { status: "In progress", parent: 88 } },
        edits: ["92 status:In progress"],
      },
      parentStatus,
    );
    assert.equal(stdout, "#92 Status: Todo → In progress\n", parentStatus);
  }
});

test("In progress 以外の値（Status の In review、Priority）を付けたときは、親を動かさない", () => {
  for (const value of ["In review", "high"]) {
    const { after } = run({ 88: { status: "Todo" }, 89: { status: "In progress", parent: 88 } }, "89", value);
    assert.deepEqual(
      after,
      {
        issues: { 88: { status: "Todo" }, 89: { status: value === "high" ? "In progress" : value, parent: 88 } },
        edits: [`89 ${value === "high" ? "priority" : "status"}:${value}`],
      },
      value,
    );
  }
});

test("親が Project に入っていないときは、親を動かさず、そのことを表示する", () => {
  const { stdout, after } = run(
    { 88: { status: "Todo", inProject: false }, 89: { status: "Todo", parent: 88 } },
    "89",
    "In progress",
  );
  assert.deepEqual(after, {
    issues: { 88: { status: "Todo", inProject: false }, 89: { status: "In progress", parent: 88 } },
    edits: ["89 status:In progress"],
  });
  assert.equal(stdout, "#89 Status: Todo → In progress\n親の #88 は Project に入っていないので、動かしません。\n");
});

test("Project に入っていない Issue に値を付けるときは、先に Project に入れてから付ける（表示だけのときは入れない）", () => {
  const { stdout, after } = run({ 120: { status: "Backlog", inProject: false } }, "120", "high");
  assert.deepEqual(after, { issues: { 120: { status: "Backlog" } }, edits: ["120 added", "120 priority:high"] });
  assert.equal(stdout, "#120 を Project に入れました。\n#120 Priority: low → high\n");
});

/** GraphQL の Project の項目。指定しない値は、着手できる Issue のもの */
const node = (
  number: number,
  o: {
    status?: string | null;
    priority?: string | null;
    state?: string;
    blockedBy?: number;
    repo?: string;
    subIssues?: { total: number; completed: number };
  } = {},
) => ({
  Status: o.status === null ? null : { name: o.status ?? "Todo" },
  Priority: o.priority === null ? null : { name: o.priority ?? "middle" },
  content: {
    number,
    title: `題 ${number}`,
    state: o.state ?? "OPEN",
    repository: { nameWithOwner: o.repo ?? "o/r" },
    issueDependenciesSummary: { blockedBy: o.blockedBy ?? 0 },
    subIssuesSummary: o.subIssues ?? { total: 0, completed: 0 },
  },
});

test("着手できる Issue は、Status が Todo で、開いていて、未解決の blocked by が無い、このリポジトリの Issue だけ", () => {
  const items = projectIssues([
    node(1),
    node(2, { status: "In progress" }),
    node(3, { state: "CLOSED" }),
    node(4, { blockedBy: 1 }),
    node(5, { repo: "o/other" }),
    node(6, { status: null }),
    // 下書きの Issue や PR（Issue でない項目は content が空になる）
    { Status: { name: "Todo" }, Priority: null, content: {} },
    node(7),
  ]);
  assert.deepEqual(
    readyIssues(items, "o/r").map((i) => i.number),
    [1, 7],
  );
});

test("着手できる Issue は Priority の順（critical → low。Priority の無いものは最後）、同じなら番号の小さい順に並ぶ", () => {
  const items = projectIssues([
    node(9, { priority: "low" }),
    node(8, { priority: null }),
    node(5, { priority: "critical" }),
    node(7, { priority: "high" }),
    node(3, { priority: "high" }),
    node(2, { priority: "middle" }),
  ]);
  assert.deepEqual(
    readyIssues(items, "o/r").map((i) => `#${i.number} ${i.priority ?? "なし"}`),
    ["#5 critical", "#3 high", "#7 high", "#2 middle", "#9 low", "#8 なし"],
  );
});

test("--ready は、着手できる Issue を Priority の順に 1 行ずつ出す（Project の項目は何ページあっても読む）", () => {
  const { stdout } = run(
    {
      10: { status: "Todo", priority: "low" },
      11: { status: "Todo", priority: "high" },
      12: { status: "In progress", priority: "critical" },
      13: { status: "Todo", priority: "critical", blockedBy: 1 },
      14: { status: "Todo", priority: "high" },
      15: { status: "Todo", priority: "critical", closed: true },
    },
    "--ready",
  );
  assert.equal(stdout, "#11 high 題 11\n#14 high 題 14\n#10 low 題 10\n");
});

test("--ready は、着手できる Issue が無ければ、そう出す", () => {
  assert.equal(run({ 12: { status: "Done" } }, "--ready").stdout, "着手できる Issue はありません。\n");
});

/** --ready --next の見本: 着手できるのは #11・#14・#10 の順（#12 は着手済み、#13 は blocked by が未解決） */
const QUEUE: Issues = {
  10: { status: "Todo", priority: "low" },
  11: { status: "Todo", priority: "high" },
  12: { status: "In progress", priority: "critical" },
  13: { status: "Todo", priority: "critical", blockedBy: 1 },
  14: { status: "Todo", priority: "high" },
};

test("--ready --next は、着手できる Issue から、一度任せたものを除いて次の 1 件を出す（逐次。/issue-loop が読む）", () => {
  assert.equal(run(QUEUE, "--ready", "--next").stdout, "#11 high 題 11\n");
  assert.equal(run(QUEUE, "--ready", "--next", "--assigned", "11").stdout, "#14 high 題 14\n");
  // 最初の回は一度任せた番号が無い（--assigned の値が空）
  assert.equal(run(QUEUE, "--ready", "--next", "--assigned", "").stdout, "#11 high 題 11\n");
  assert.equal(run(QUEUE, "--ready", "--next", "--assigned", "11,14,10").stdout, "任せられる Issue はありません。\n");
  // $ARGUMENTS で番号を選んだときは、そのうちの着手できるものだけ（着手できない #12 は出さない）
  assert.equal(run(QUEUE, "--ready", "--next", "--only", "10,12").stdout, "#10 low 題 10\n");
});

test("--ready --next --parallel は、作業中が 3 本になるまでの空きの分だけ出す", () => {
  assert.equal(run(QUEUE, "--ready", "--next", "--parallel").stdout, "#11 high 題 11\n#14 high 題 14\n#10 low 題 10\n");
  assert.equal(
    run(QUEUE, "--ready", "--next", "--parallel", "--assigned", "11,12", "--running", "11,12").stdout,
    "#14 high 題 14\n",
  );
  assert.equal(
    run(QUEUE, "--ready", "--next", "--parallel", "--assigned", "", "--running", "").stdout,
    "#11 high 題 11\n#14 high 題 14\n#10 low 題 10\n",
  );
  assert.equal(
    run(QUEUE, "--ready", "--next", "--parallel", "--running", "1,2,3").stdout,
    "任せられる Issue はありません。\n",
  );
});

test("--ready --next の引数が違えば、使い方を出して 1 で終える", () => {
  for (const args of [
    ["--assigned"],
    ["--assigned", "x"],
    ["--assigned", "1,"],
    ["--running", "1 2"],
    ["--only", ""],
    ["--limit", "2"],
    ["--parallel", "--parallel"],
    ["11"],
  ]) {
    const r = fail(QUEUE, "--ready", "--next", ...args);
    assert.equal(r.status, 1, args.join(" "));
    assert.match(r.stderr, /使い方: .*--ready --next/, args.join(" "));
  }
});

test("開いている sub-issue のある親の Issue は、着手できるものに出さない（sub-issue ごとに PR を分けるため）", () => {
  const items = projectIssues([
    node(20, { subIssues: { total: 2, completed: 1 } }),
    node(21, { subIssues: { total: 2, completed: 2 } }),
    node(22),
  ]);
  assert.deepEqual(
    readyIssues(items, "o/r").map((i) => i.number),
    [21, 22],
  );
});

test("Project の項目のうち、番号・題・状態・リポジトリのどれかが読めないものは飛ばす", () => {
  const good = node(1);
  const content = { ...good.content };
  const broken = [
    null,
    { Status: null, Priority: null },
    { ...good, content: null },
    { ...good, content: { ...content, number: "1" } },
    { ...good, content: { ...content, title: null } },
    { ...good, content: { ...content, state: 1 } },
    { ...good, content: { ...content, repository: null } },
    { ...good, content: { ...content, repository: { nameWithOwner: 1 } } },
  ];
  assert.deepEqual(projectIssues(broken), []);
  assert.deepEqual(
    projectIssues([...broken, good]).map((i) => i.number),
    [1],
  );
});

test("Project の欄の値や数が読めない形なら、値は無い、数は 0 とみなす", () => {
  const { content } = node(1);
  const read = (over: Record<string, unknown>) => projectIssues([{ content: { ...content, ...over } }])[0];
  assert.equal(projectIssues([{ content, Status: { name: 1 } }])[0]?.status, null);
  assert.equal(read({ issueDependenciesSummary: { blockedBy: "1" } })?.openBlockers, 0);
  for (const subs of [{ total: 3 }, { completed: 1 }, { total: "3", completed: 1 }, { total: 3, completed: "1" }]) {
    assert.equal(read({ subIssuesSummary: subs })?.openSubIssues, 0, JSON.stringify(subs));
  }
});

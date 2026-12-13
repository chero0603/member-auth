// Issue の Status を動かすスクリプト（kit/project-status.mjs）が、sub-issue に着手したときに親の Status も合わせるか、
// Project に入っていない Issue に値を付けるときに Project に入れるか。
// GitHub に届かないよう、PATH の先頭に偽の gh を置き、Issue と Project の状態を一時的なファイルで持たせて実行する。
// テストの型では process が any になる（@cloudflare/workers-types の宣言）ので、PATH の付け足しは sh で行う
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(new URL("../kit/project-status.mjs", import.meta.url));

/**
 * 偽の gh。隣の状態のファイル（Issue 番号ごとの Status・親・Project に入っているか）を読み、スクリプトが使う呼び出しにだけ答える。
 * item-edit は Status を書き換え、動かした項目と選択肢を edits に残す。知らない呼び出しは失敗にする
 */
const FAKE_GH = `#!/usr/bin/env node
const fs = require("node:fs");
const file = require("node:path").join(__dirname, "state.json");
const state = JSON.parse(fs.readFileSync(file, "utf8"));
const args = process.argv.slice(2);
const print = (value) => process.stdout.write(JSON.stringify(value));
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
if (args[0] === "api" && args[1] === "graphql") {
  const query = args[3];
  const issue = /issue\\(number: (\\d+)\\)/.exec(query);
  if (issue) print({ data: { repository: { issue: issueNode(issue[1]) } } });
  else if (/repositoryOwner[\\s\\S]*projectV2\\(number: 2\\)/.test(query))
    print({ data: { repositoryOwner: { projectV2: { fields: { nodes: [
      { id: "status", name: "Status", options: options("status:", ["Backlog", "Todo", "In progress", "In review", "Done"]) },
      { id: "priority", name: "Priority", options: options("priority:", ["critical", "high", "middle", "low"]) },
      {},
    ] } } } } });
  else process.exit(1);
} else if (args[0] === "project" && args[1] === "item-edit") {
  const value = (name) => args[args.indexOf(name) + 1];
  const number = value("--id").slice("item-".length);
  const option = value("--single-select-option-id");
  if (option.startsWith("status:")) state.issues[number].status = option.slice("status:".length);
  state.edits.push(number + " " + option);
  fs.writeFileSync(file, JSON.stringify(state));
} else if (args[0] === "repo" && args[1] === "view") {
  process.stdout.write("o/r\\n");
} else if (args[0] === "project" && args[1] === "item-add") {
  const number = /\\/issues\\/(\\d+)$/.exec(args[args.indexOf("--url") + 1])[1];
  delete state.issues[number].inProject;
  state.edits.push(number + " added");
  fs.writeFileSync(file, JSON.stringify(state));
} else if (args[0] === "api" && /\\/dependencies\\/blocked_by$/.test(args[1])) {
  print([]);
} else {
  console.error("偽の gh が知らない呼び出し: " + args.join(" "));
  process.exit(1);
}
`;

type Issues = Record<number, { status: string; parent?: number; inProject?: false }>;

/** issues の状態で、スクリプトを args で実行する。表示と、実行後の Issue の状態と、動かした項目を返す */
const run = (issues: Issues, ...args: string[]): { stdout: string; after: unknown } => {
  const dir = mkdtempSync(join(tmpdir(), "project-status-"));
  try {
    const gh = join(dir, "gh");
    writeFileSync(gh, FAKE_GH);
    chmodSync(gh, 0o755);
    const statePath = join(dir, "state.json");
    writeFileSync(statePath, JSON.stringify({ issues, edits: [] }));
    const stdout = execFileSync("sh", ["-c", 'PATH="$0:$PATH" exec node "$@"', dir, SCRIPT, ...args], {
      encoding: "utf8",
    });
    const after: unknown = JSON.parse(readFileSync(statePath, "utf8"));
    return { stdout, after };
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

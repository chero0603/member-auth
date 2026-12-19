// /issue-loop の進行条件（kit/issue-loop.ts）。模擬の Project（Status・Priority）と、各 Issue が「マージ」か「停止」で終わる模擬の
// 作業者で、逐次（1 本ずつ）と並列（3 本まで）の両方を最後まで回し、承認済み（着手できる）の Issue だけを、着手できる順に、一度ずつ
// 任せるかを確かめる。着手できるかの判定は kit/project-status.mjs --ready と同じ kit/project.ts を使う
import assert from "node:assert/strict";
import { test } from "node:test";
import { nextAssignments } from "../kit/issue-loop.ts";
import { projectIssues, readyIssues } from "../kit/project.ts";

/** 模擬の Issue。outcome は作業者が終えたときの結果（停止したものは、Status を Todo のまま残すことがある） */
type Mock = { status: string; priority: string; outcome: "merged" | "stopped"; blockedBy?: number };

/** 模擬の Project から、着手できる Issue の番号（kit/project-status.mjs --ready の順） */
const readyNumbers = (issues: Map<number, Mock>) =>
  readyIssues(
    projectIssues(
      [...issues].map(([number, i]) => ({
        Status: { name: i.status },
        Priority: { name: i.priority },
        content: {
          number,
          title: `題 ${number}`,
          state: "OPEN",
          repository: { nameWithOwner: "o/r" },
          issueDependenciesSummary: { blockedBy: i.blockedBy ?? 0 },
        },
      })),
    ),
    "o/r",
  ).map((i) => i.number);

/**
 * 着手できる Issue を、作業中が limit 本になるまで任せ、作業中のうち最も古いものを終えるたびに取り直す。マージする作業者は
 * 着手のときに Status を In progress にし、終えたら Done にする。止まった作業者は Status を Todo のまま残す（着手できるものに
 * 残り続ける）。1 本目が終わった後に、人が #7（critical）を Todo にする（回している途中で着手できるものが変わる）
 */
function runQueue(limit: number) {
  const issues = new Map<number, Mock>([
    [1, { status: "Todo", priority: "high", outcome: "merged" }],
    [2, { status: "Todo", priority: "critical", outcome: "stopped" }],
    [3, { status: "Backlog", priority: "critical", outcome: "merged" }],
    [4, { status: "Todo", priority: "low", outcome: "merged" }],
    [5, { status: "Todo", priority: "middle", outcome: "stopped" }],
    [6, { status: "Todo", priority: "high", outcome: "merged", blockedBy: 1 }],
    [7, { status: "Backlog", priority: "critical", outcome: "merged" }],
  ]);
  const assigned: number[] = [];
  const running: number[] = [];
  const merged: number[] = [];
  const stopped: number[] = [];
  let maxRunning = 0;
  for (let round = 0; round < 100; round++) {
    for (const n of nextAssignments(readyNumbers(issues), { running, assigned }, limit)) {
      assigned.push(n);
      running.push(n);
      const issue = issues.get(n);
      assert.ok(issue, `#${n} は Project に無い`);
      if (issue.outcome === "merged") issue.status = "In progress";
    }
    maxRunning = Math.max(maxRunning, running.length);
    const done = running.shift();
    if (done === undefined) return { assigned, merged, stopped, maxRunning };
    const issue = issues.get(done);
    assert.ok(issue);
    if (issue.outcome === "merged") {
      issue.status = "Done";
      merged.push(done);
    } else stopped.push(done);
    const approved = issues.get(7);
    if (approved && merged.length + stopped.length === 1) approved.status = "Todo";
  }
  throw new Error("終わらない");
}

test("逐次（1 本ずつ）は、着手できる Issue を着手できる順に一度ずつ任せ、止まったもの（Todo のまま）を再び任せない", () => {
  const r = runQueue(1);
  // #3 は Backlog（承認前）、#6 は blocked by が未解決なので任せない。#7 は途中で承認されたので、その時点の順で任せる
  assert.deepEqual(r.assigned, [2, 7, 1, 5, 4]);
  assert.deepEqual(r.stopped, [2, 5]);
  assert.deepEqual(r.merged, [7, 1, 4]);
  assert.equal(r.maxRunning, 1);
});

test("並列（3 本まで）は、作業中を 3 本以下に保ちながら、逐次と同じ Issue を一度ずつ任せる", () => {
  const r = runQueue(3);
  assert.deepEqual(r.assigned, [2, 1, 5, 7, 4]);
  assert.equal(r.maxRunning, 3);
  assert.equal(new Set(r.assigned).size, r.assigned.length, "同じ Issue を二度任せた");
  const sequential = runQueue(1);
  assert.deepEqual(new Set(r.assigned), new Set(sequential.assigned));
  assert.deepEqual(new Set(r.stopped), new Set(sequential.stopped));
});

test("作業中のものと一度任せたものは除き、空きの本数だけ、着手できる順のまま返す", () => {
  assert.deepEqual(nextAssignments([4, 2, 9, 7], { running: [], assigned: [] }, 1), [4]);
  assert.deepEqual(nextAssignments([4, 2, 9, 7], { running: [4], assigned: [4, 2] }, 3), [9, 7]);
  // 作業中が上限に達していれば、何も返さない（作業中だけを渡し、一度任せたものに入れ忘れても同じ番号を返さない）
  assert.deepEqual(nextAssignments([4, 2, 9, 7], { running: [4, 2, 9], assigned: [] }, 3), []);
  assert.deepEqual(nextAssignments([4, 2, 9, 7], { running: [4], assigned: [] }, 3), [2, 9]);
  assert.deepEqual(nextAssignments([4, 4, 2], { running: [], assigned: [] }, 3), [4, 2]);
});

// マージの関門（.claude/hooks/merge-gate.mjs）が、手元の確かめ（local-test）とエージェントレビュー（agent-review）の記録と、
// gh api のコマンドを見て止めるかの判定（kit/gate.ts）
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  agentReviewBlocker,
  agentReviewDescription,
  closesBlocker,
  ghApiBlocker,
  localTestBlocker,
  localTestDescription,
} from "../kit/gate.ts";

const MAIN = "c".repeat(40);
const passed = { state: "success", description: localTestDescription(MAIN) };

test("最新のコミットの local-test が合格で、確かめたときの main が今の main と同じなら通す", () => {
  assert.equal(localTestBlocker(passed, MAIN), null);
});

test("local-test の記録が無い・合格でない・確かめた後に main が進んでいるときは止め、次にすることを返す", () => {
  assert.match(localTestBlocker(undefined, MAIN) ?? "", /local-test の記録がありません。node kit\/verify\.mjs/);
  for (const state of ["failure", "error", "pending"]) {
    assert.match(localTestBlocker({ ...passed, state }, MAIN) ?? "", /合格していません/, state);
  }
  assert.match(localTestBlocker(passed, "d".repeat(40)) ?? "", /main が進んでいます。main を取り込んで/);
  assert.match(
    localTestBlocker({ state: "success", description: "" }, MAIN) ?? "",
    /main が進んでいます/,
    "説明が無い",
  );
});

test("記録の説明には、確かめたときの main の SHA を入れ、GitHub の上限（140 文字）に収める", () => {
  assert.ok(localTestDescription(MAIN).includes(MAIN));
  assert.ok(localTestDescription(MAIN).length <= 140, localTestDescription(MAIN));
});

/** 差分の指紋（kit/review-fingerprint.mjs が返す SHA-256 の 16 進） */
const FP = "f".repeat(64);
const reviewed = { state: "success", description: agentReviewDescription(FP) };

test("agent-review の記録の説明には、審査した差分の指紋を入れ、GitHub の上限（140 文字）に収める", () => {
  assert.ok(agentReviewDescription(FP).includes(FP));
  assert.ok(agentReviewDescription(FP).length <= 140, agentReviewDescription(FP));
});

test("agent-review が合格で、審査した差分の指紋が今の差分と同じなら通す（main を取り込んでも、PR の差分が同じなら通す）", () => {
  assert.equal(agentReviewBlocker(reviewed, FP), null);
});

test("agent-review の記録が無い・合格でない・審査した後に PR の差分が変わったときは止め、次にすることを返す", () => {
  assert.match(agentReviewBlocker(undefined, FP) ?? "", /agent-review の記録がありません/);
  for (const state of ["failure", "error", "pending"]) {
    assert.match(agentReviewBlocker({ ...reviewed, state }, FP) ?? "", /合格していません/, state);
  }
  assert.match(agentReviewBlocker(reviewed, "e".repeat(64)) ?? "", /差分が変わっています。.*2 回目の審査/);
  // 以前の形の記録（指紋の無い説明）は、どの差分を審査したか分からないので通さない
  assert.match(
    agentReviewBlocker({ state: "success", description: "審査の止める指摘を解消" }, FP) ?? "",
    /差分が変わっています/,
  );
  assert.match(agentReviewBlocker(reviewed, null) ?? "", /差分を読めません/);
});

const SHA = "a".repeat(40);

test("Claude Code が gh api で合格の記録（statuses）を書き込むコマンドは、どの形でも止める", () => {
  for (const command of [
    `gh api repos/o/r/statuses/${SHA} -f state=success -f context=agent-review`,
    `gh api repos/o/r/statuses/${SHA} -f state=success -f context=local-test`,
    `gh api repos/o/r/statuses/${SHA}/../../git/refs -f sha=x`,
    `g"h" api repos/o/r/stat\\uses/${SHA} -f state=success`,
    `curl -X POST https://api.github.com/repos/o/r/statuses/${SHA}`,
    `echo ok && gh api repos/o/r/statuses/${SHA} -f state=success`,
  ]) {
    assert.match(ghApiBlocker(command) ?? "", /review-record\.mjs/, command);
  }
});

test("API からのマージと、GraphQL の更新・ファイル入力は止める。読むだけの gh api は通す", () => {
  for (const command of [
    "gh api -X PUT repos/o/r/pulls/1/merge",
    `gh api graphql -f query='mutation { mergePullRequest(input: {}) { clientMutationId } }'`,
    "gh api repos/o/r/pulls/1 --input body.json",
  ]) {
    assert.match(ghApiBlocker(command) ?? "", /マージ/, command);
  }
  for (const command of [
    `gh api repos/o/r/commits/${SHA}/status`,
    "gh api repos/o/r/issues/1/dependencies/blocked_by",
    "gh pr view 1 --json headRefOid",
    "git status",
  ]) {
    assert.equal(ghApiBlocker(command), null, command);
  }
});

const CO = "Co-Authored-By: Claude <noreply@anthropic.com>";

test("Issue のブランチの PR は、本文がそのブランチの Issue を閉じ、ほかの Issue を閉じないときだけ通す", () => {
  assert.equal(
    closesBlocker("chore/126-dev-metrics", "Closes #126\n\n## Why\n#125 の試行は別に行う", ["数字を出す\n\n" + CO]),
    null,
  );
  assert.equal(closesBlocker("fix/7-login", "CLOSES #7", []), null, "大文字小文字を問わない");
  assert.equal(closesBlocker("feat/8-x", "Resolved: #8", []), null, "コロンの付いた書き方");
});

test("並列で動かした作業者どうしで本文を取り違え、ブランチと違う Issue を閉じる PR は止める", () => {
  assert.match(closesBlocker("chore/126-dev-metrics", "Closes #123\n\n## Why", []) ?? "", /Closes #126/);
});

test("本文かコミットのメッセージ（squash マージのコミットに入る）が、ほかの Issue も閉じるときは止める", () => {
  assert.match(closesBlocker("chore/126-x", "Closes #126\n\nあわせて fixes #12", []) ?? "", /#12/);
  assert.match(closesBlocker("chore/126-x", "Closes #126", ["直す\n\nCloses #5"]) ?? "", /#5/);
  assert.match(closesBlocker("chore/126-x", "Closes #126", ["closed owner/repo#9"]) ?? "", /#9/);
});

test("Issue のブランチでない PR（Dependabot など）は、閉じる Issue を確かめない", () => {
  assert.equal(closesBlocker("dependabot/npm_and_yarn/hono-4.12.0", "Bumps hono", []), null);
});

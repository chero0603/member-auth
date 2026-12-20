// マージの関門（kit/merge.mjs）が、手元の確かめ（local-test）とエージェントレビュー（agent-review）の記録と、
// gh api のコマンドを見て止めるかの判定（kit/gate.ts）
import assert from "node:assert/strict";
import { decision as test } from "./decision.ts";
import {
  agentReviewBlocker,
  agentReviewDescription,
  closesBlocker,
  ciPassed,
  decisionsBlocker,
  ghApiBlocker,
  localTestBlocker,
  localTestDescription,
  mergeGap,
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
  assert.match(localTestDescription(MAIN), new RegExp(MAIN));
  assert.ok(localTestDescription(MAIN).length <= 140, localTestDescription(MAIN));
});

test("マージの後: 確かめた main と、マージされた直前の main が同じなら、確かめ直さない", () => {
  assert.equal(mergeGap(passed, MAIN), null);
});

test("マージの後: main が違う・記録が無い・合格でない・直前の main を調べられないときは、確かめ直す理由を返す", () => {
  assert.match(mergeGap(passed, "d".repeat(40)) ?? "", /別の変更が main に入っています（確かめた main と違う）/);
  assert.match(mergeGap({ state: "success", description: "" }, MAIN) ?? "", /別の変更が main に入っています/);
  assert.match(mergeGap(undefined, MAIN) ?? "", /手元の確かめ（local-test）の合格を読めません/);
  assert.match(mergeGap({ ...passed, state: "failure" }, MAIN) ?? "", /手元の確かめ（local-test）の合格を読めません/);
  assert.match(mergeGap(passed, null) ?? "", /マージされた直前の main を調べられません/);
});

/** 差分の指紋（kit/review-fingerprint.mjs が返す SHA-256 の 16 進） */
const FP = "f".repeat(64);
const reviewed = { state: "success", description: agentReviewDescription(FP) };

test("agent-review の記録の説明には、審査した差分の指紋を入れ、GitHub の上限（140 文字）に収める", () => {
  assert.match(agentReviewDescription(FP), new RegExp(FP));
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
const REPO = "o/r";
/** 閉じる先の Issue が開いているか（既定はどれも開いている） */
const OPEN = () => true;

test("Issue のブランチの PR は、本文がそのブランチの Issue を閉じ、ほかの Issue を閉じないときだけ通す", () => {
  assert.equal(
    closesBlocker(
      "chore/126-dev-metrics",
      "Closes #126\n\n## Why\n#125 の試行は別に行う",
      ["数字を出す\n\n" + CO],
      REPO,
      OPEN,
    ),
    null,
  );
  assert.equal(closesBlocker("fix/7-login", "CLOSES #7", [], REPO, OPEN), null, "大文字小文字を問わない");
  assert.equal(closesBlocker("feat/8-x", "Resolved: #8", [], REPO, OPEN), null, "コロンの付いた書き方");
  assert.equal(closesBlocker("feat/9-x", "Closes O/R#9", [], REPO, OPEN), null, "このリポジトリを名前で書いたもの");
  assert.equal(
    closesBlocker("feat/9-x", "Fixes https://github.com/o/r/issues/9", [], REPO, OPEN),
    null,
    "Issue の URL",
  );
});

test("並列で動かした作業者どうしで本文を取り違え、ブランチと違う Issue を閉じる PR は止める", () => {
  assert.match(closesBlocker("chore/126-dev-metrics", "Closes #123\n\n## Why", [], REPO, OPEN) ?? "", /Closes #126/);
  assert.match(
    closesBlocker("chore/126-x", "Closes other/repo#126", [], REPO, OPEN) ?? "",
    /Closes #126/,
    "別のリポジトリの同じ番号",
  );
});

test("本文かコミットのメッセージ（squash マージのコミットに入る）が、ほかの Issue も閉じるときは止め、直し方を返す", () => {
  const inBody = closesBlocker("chore/126-x", "Closes #126\n\nあわせて fixes #12", [], REPO, OPEN) ?? "";
  assert.match(inBody, /#12/);
  assert.match(inBody, /gh pr edit/, "本文は直せる");
  const inCommit = closesBlocker("chore/126-x", "Closes #126", ["直す\n\nCloses #5"], REPO, OPEN) ?? "";
  assert.match(inCommit, /#5/);
  assert.match(inCommit, /新しいブランチ/, "コミットのメッセージは force push できないので、作り直す");
  assert.match(
    closesBlocker("chore/126-x", "Closes #126", ["Resolves https://github.com/o/r/issues/7"], REPO, OPEN) ?? "",
    /#7/,
  );
  assert.match(closesBlocker("chore/126-x", "Closes #126", ["closed other/repo#9"], REPO, OPEN) ?? "", /other\/repo#9/);
});

test("Issue のブランチでない PR（Dependabot など）は、閉じる Issue を確かめない", () => {
  assert.equal(closesBlocker("dependabot/npm_and_yarn/hono-4.12.0", "Bumps hono", [], REPO, OPEN), null);
});

test("ほかの Issue を閉じる書き方でも、その Issue がもう閉じていれば止めない（main に入っても何も起きない）", () => {
  const closed = (ref: string) => ref !== "o/r#126";
  // 経緯の説明に、閉じた Issue を閉じる書き方で引いたコミットのメッセージ
  assert.equal(
    closesBlocker("chore/121-x", "Closes #121", ["説明\n\n本文が一時的に Closes #126 になった"], REPO, closed),
    null,
  );
  assert.match(
    closesBlocker("chore/121-x", "Closes #121", ["fixes #5"], REPO, closed) ?? "",
    /#5/,
    "開いているものは止める",
  );
});

/** PR の本文。decisions は Decisions の節の中身（見出しの次の行から） */
const bodyWith = (decisions: string) =>
  `Closes #184\n\n## Why\n\n理由\n\n## Decisions\n${decisions}\n## Verification\n\n確かめた\n`;

test("Issue のブランチの PR は、自分で決めたことか「なし」を Decisions の節に書いていれば通す", () => {
  assert.equal(decisionsBlocker("chore/184-x", bodyWith("\n- 節は関門で確かめる。審査役には渡さない\n")), null);
  assert.equal(decisionsBlocker("chore/184-x", bodyWith("\nなし\n")), null);
  assert.equal(decisionsBlocker("chore/184-x", bodyWith("なし\n")), null, "見出しのすぐ次の行");
  assert.equal(decisionsBlocker("chore/184-x", "Closes #184\r\n\r\n## Decisions\r\n\r\nなし"), null, "CRLF・最後の節");
  assert.equal(decisionsBlocker("chore/184-x", bodyWith("\n### 判定の場所\n\n関門\n")), null, "小見出しで分けたもの");
});

test("Decisions の節が無い PR は止め、直し方を返す", () => {
  const reason = decisionsBlocker("chore/184-x", "Closes #184\n\n## Why\n\nDecisions は無い") ?? "";
  assert.match(reason, /## Decisions/);
  assert.match(reason, /gh pr edit/);
  assert.match(
    decisionsBlocker("chore/184-x", "## Why\n\n### Decisions\n\nなし") ?? "",
    /Decisions/,
    "ほかの節の小見出し",
  );
});

test("Decisions の節が空か、ひな形の説明（HTML コメント）のままの PR は止める", () => {
  assert.match(decisionsBlocker("chore/184-x", bodyWith("\n")) ?? "", /Decisions/);
  assert.match(
    decisionsBlocker("chore/184-x", bodyWith("\n<!-- 決めたこと。\n無ければ「なし」 -->\n")) ?? "",
    /Decisions/,
  );
  assert.match(decisionsBlocker("chore/184-x", "Closes #184\n\n## Decisions") ?? "", /Decisions/, "見出しで終わる本文");
});

test("コードブロックに貼った出力の中の「## Decisions」は節とみなさず、上位の見出しも次の節とみなす", () => {
  const quoted = "## Verification\n\n```\n## Decisions\n\nなし\n```\n";
  assert.match(decisionsBlocker("chore/184-x", quoted) ?? "", /Decisions/, "節は無く、出力の引用だけ");
  assert.match(decisionsBlocker("chore/184-x", "## Decisions\n\n# Verification\n\n確かめた") ?? "", /Decisions/);
  assert.equal(decisionsBlocker("chore/184-x", bodyWith("\n```\n決めた形\n```\n")), null, "節の中身がコードブロック");
});

test("前の節の文中に 3 つのバッククォートがあっても、あとのコードブロックと組にせず、Decisions の節を通す", () => {
  const body =
    "Closes #318\n\n## What changed\n\n文中の ``` を数えない\n\n## Decisions\n\n- 行の頭のものだけ組にする\n\n" +
    "## Verification\n\n```\n$ npm test\n```\n";
  assert.equal(decisionsBlocker("fix/318-x", body), null);
});

test("箇条書きの中のコードブロックも、行の頭の囲みと同じく組にする", () => {
  const listBlock = "## What changed\n\n- ```text\n  example\n  ```\n\n";
  const filled = `Closes #318\n\n${listBlock}## Decisions\n\nなし\n\n## Verification\n\n\`\`\`\n$ npm test\n\`\`\`\n`;
  assert.equal(decisionsBlocker("fix/318-x", filled), null, "Decisions に内容がある");
  const nested = "## What changed\n\n1. 手順\n   - ```sh\n     node a.mjs\n     ```\n\n";
  assert.equal(
    decisionsBlocker(
      "fix/318-x",
      `Closes #318\n\n${nested}## Decisions\n\nなし\n\n## Verification\n\n\`\`\`\nok\n\`\`\`\n`,
    ),
    null,
    "入れ子の箇条書き",
  );
  const empty = `Closes #318\n\n${listBlock}## Decisions\n\n## Verification\n\n\`\`\`\n## Decisions\nなし\n\`\`\`\n`;
  assert.match(
    decisionsBlocker("fix/318-x", empty) ?? "",
    /Decisions/,
    "空の Decisions を、出力の中の見出しで通さない",
  );
});

test("行の頭でも、後ろにバッククォートのある 3 つのバッククォートは文中のコードで、コードブロックを始めない", () => {
  const inline = "## What changed\n\n- ```a `b` c``` を例に追加\n\n";
  const filled = `Closes #318\n\n${inline}## Decisions\n\nなし\n\n## Verification\n\n\`\`\`\n$ npm test\n\`\`\`\n`;
  assert.equal(decisionsBlocker("fix/318-x", filled), null, "Decisions に内容がある");
  const empty = `Closes #318\n\n${inline}## Decisions\n\n## Verification\n\n\`\`\`\n## Decisions\nなし\n\`\`\`\n`;
  assert.match(
    decisionsBlocker("fix/318-x", empty) ?? "",
    /Decisions/,
    "空の Decisions を、出力の中の見出しで通さない",
  );
});

test("コードブロックは、開きと同じ文字で開きより短くない囲みで閉じ、閉じなければ本文の最後まで続く", () => {
  const output = (fenced: string) => `Closes #318\n\n## Decisions\n\n## Verification\n\n${fenced}`;
  const block = (open: string, close: string) => output(`${open}\n## Decisions\nなし\n${close}\n`);
  assert.match(decisionsBlocker("fix/318-x", block("~~~", "~~~")) ?? "", /Decisions/, "チルダの囲み");
  assert.match(
    decisionsBlocker("fix/318-x", output("````\n```\n## Decisions\nなし\n```\n````\n")) ?? "",
    /Decisions/,
    "長い囲みの中の短い囲み",
  );
  assert.match(
    decisionsBlocker("fix/318-x", output("```\n```text\n## Decisions\nなし\n```\n")) ?? "",
    /Decisions/,
    "後ろに文字のある囲みは閉じない",
  );
  assert.match(
    decisionsBlocker("fix/318-x", "Closes #318\n\n```\n貼った出力\n\n## Decisions\n\nなし\n") ?? "",
    /Decisions/,
    "閉じない囲みのあとの見出しは、コードブロックの中",
  );
});

test("字下げ 4 文字以上の囲みの印は、字下げしたコードブロックの中身で、囲みを開きも閉じもしない", () => {
  const indented = "## What changed\n\n修正前のエラー箇所\n\n    foo(bar)\n        ~~~\n\n";
  assert.equal(
    decisionsBlocker(
      "fix/318-x",
      `Closes #318\n\n${indented}## Decisions\n\nなし\n\n## Verification\n\n\`\`\`\nok\n\`\`\`\n`,
    ),
    null,
    "字下げしたコードブロックの中の ~~~",
  );
  assert.match(
    decisionsBlocker(
      "fix/318-x",
      "Closes #318\n\n## Decisions\n\n## Verification\n\n```\n$ cat a.md\n    ```\n## Decisions\nなし\n```\n",
    ) ?? "",
    /Decisions/,
    "囲みの中の字下げ 4 文字の印は閉じない",
  );
});

test("Issue のブランチでない PR（Dependabot など）は、Decisions の節を確かめない", () => {
  assert.equal(decisionsBlocker("dependabot/npm_and_yarn/hono-4.12.0", "Bumps hono"), null);
  assert.equal(
    decisionsBlocker("dependabot/github_actions/actions/7-x", "Bumps actions"),
    null,
    "途中が <語>/<数字>- の形",
  );
});

test("閉じる書き方は、GitHub が読む形（現在形・過去形・空白が続くもの・長い名前の URL）をすべて読む", () => {
  for (const word of ["close", "closes", "closed", "fix", "fixes", "fixed", "resolve", "resolves", "resolved"]) {
    assert.equal(closesBlocker("fix/7-x", `${word} #7`, [], REPO, OPEN), null, word);
  }
  assert.equal(closesBlocker("fix/7-x", "Closes  #7", [], REPO, OPEN), null, "空白が 2 つ");
  assert.equal(
    closesBlocker("fix/7-x", "Closes https://github.com/owner/repo-1/issues/7", [], "Owner/repo-1", OPEN),
    null,
    "URL",
  );
});

test("ほかの Issue を閉じるときの理由: このリポジトリのものは #番号、ほかはリポジトリの名前を付けて、すべて挙げる", () => {
  assert.match(
    closesBlocker("fix/7-x", "Closes #7, fixes #12, fixes other/repo#3", [], "O/R", OPEN) ?? "",
    /^本文が開いている #12、other\/repo#3 も閉じます。/,
  );
  assert.match(
    closesBlocker("fix/7-x", "Closes #7", ["fixes #12"], REPO, OPEN) ?? "",
    /開いている #12 も閉じます[^]*メッセージを直して、PR を作り直してください。$/,
  );
});

test("gh api の判定: 空白が続いても同じものとして止め、gh api でないコマンドは、同じ語を含んでも止めない", () => {
  assert.match(ghApiBlocker("gh  api -X PUT repos/o/r/pulls/1/merge") ?? "", /マージ/);
  for (const command of ["ls docs/merge", "git log --grep mergePullRequest", "cat statuses"]) {
    assert.equal(ghApiBlocker(command), null, command);
  }
});

test("PR の必須ジョブと工程はすべて完了・成功した場合だけ通す", () => {
  const ok = { status: "completed", conclusion: "success" };
  const ci = {
    ...ok,
    steps: ["Install dependencies", "Check code and tests", "Check secrets"].map((name) => ({ name, ...ok })),
  };
  const decisions = { ...ok, steps: [{ name: "Measure decisions", ...ok }] };
  assert.ok(ciPassed(ci, decisions));
  assert.ok(!ciPassed(undefined, decisions));
  assert.ok(!ciPassed(ci, undefined));
  for (const change of [{ status: "in_progress" }, { conclusion: "skipped" }, { conclusion: "failure" }]) {
    assert.ok(!ciPassed({ ...ci, ...change }, decisions));
    assert.ok(!ciPassed(ci, { ...decisions, ...change }));
    assert.ok(!ciPassed(ci, { ...decisions, steps: decisions.steps.map((s) => ({ ...s, ...change })) }));
  }
  for (const step of ci.steps) assert.ok(!ciPassed({ ...ci, steps: ci.steps.filter((s) => s !== step) }, decisions));
  assert.ok(!ciPassed(ci, { ...decisions, steps: ci.steps }));
});

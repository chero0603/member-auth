import assert from "node:assert/strict";
import { test } from "node:test";
import { reviewPlan, reviewProblem } from "../kit/review-adapter.ts";

test("3 CLI の独立した読み取り専用の起動方法と正しさの代替を区別する", () => {
  const claude = reviewPlan("claude", true);
  const copilot = reviewPlan("copilot", true);
  const codex = reviewPlan("codex", true);
  assert.match(claude?.agent ?? "", /Read・Grep・Glob/);
  assert.match(copilot?.agent ?? "", /view・grep・glob/);
  assert.match(codex?.agent ?? "", /^node kit\/codex-review\.mjs --agent /);
  assert.match(claude?.fallback ?? "", /code-review medium/);
  assert.match(copilot?.fallback ?? "", /code-review サブエージェント/);
  assert.equal(codex?.fallback, null);
  assert.equal(reviewPlan("codex", false), null);
  assert.equal(reviewPlan("unknown", true), null);
});

const current = {
  head: "a".repeat(40),
  fingerprint: "b".repeat(64),
  security: true,
  files: 2,
  number: "9",
  configured: true,
  codexAvailable: true,
  changed: ["kit/check.ts", "test/check.test.ts"],
  lineExists: (_file: string, line: number) => line <= 2,
};
const verdict = `判定 ${current.head} 要件合格 正しさ合格 セキュリティ合格 ${current.fingerprint}`;
const approval = `## 審査の結果（1 回目）
審査環境 codex 設定
要件 合格
要件根拠 test/check.test.ts:2
正しさ 合格
正しさ根拠 kit/check.ts:1
セキュリティ 合格 pr-9.diff 2件
セキュリティ根拠 kit/check.ts:2
${verdict}`;

test("別の CLI の代替を使える条件と審査対象外を確認する", () => {
  assert.equal(reviewProblem(approval, current), null);
  for (const cli of ["claude", "copilot"]) {
    assert.equal(reviewProblem(approval.replace("codex 設定", cli + " 終了3"), current), null);
    assert.equal(
      reviewProblem(approval.replace("codex 設定", cli + " 未設定"), { ...current, configured: false }),
      null,
    );
  }
  const exempt = approval
    .replace(/^セキュリティ 合格 .*\nセキュリティ根拠 .*\n/m, "")
    .replace("セキュリティ合格", "セキュリティ対象外");
  assert.equal(reviewProblem(exempt, { ...current, security: false }), null);
  assert.ok(reviewProblem(exempt, current));
});

test("未対応・審査不能・不合格・根拠不足・差分違いでは記録しない", () => {
  for (const bad of [
    approval.replace("codex", "other"),
    approval.replace("設定", "終了3"),
    approval.replace("正しさ 合格", "正しさ 不合格"),
    approval.replace("要件 合格", "要件 審査不能"),
    approval.replace("審査環境", "審査できません\n審査環境"),
    approval.replace(/^正しさ .*\n/m, ""),
    approval.replace("pr-9.diff", "pr-8.diff"),
    approval.replace("2件", "1件"),
    approval.replace("kit/check.ts:1", "unrelated.ts:1"),
    approval.replace("kit/check.ts:1", "kit/check.ts:0"),
    approval.replace("kit/check.ts:1", "kit/check.ts:3"),
    approval.replace("要件根拠 test/check.test.ts:2", ""),
    approval.replace("要件根拠 test/check.test.ts:2", "要件根拠 なし"),
    approval.replace("要件 合格", "要件 合格\n要件 合格"),
    approval.replace(current.head, "c".repeat(40)),
    approval.replace(current.fingerprint, "d".repeat(64)),
    "## 審査の結果（1 回目）\n" + verdict,
  ])
    assert.ok(reviewProblem(bad, current), bad);
  assert.ok(reviewProblem(approval, { ...current, configured: false }));
  assert.ok(reviewProblem(approval, { ...current, codexAvailable: false }));
  assert.ok(reviewProblem(approval, { ...current, fingerprint: "e".repeat(64) }));
});

test("根拠欄に理由付きの保留や審査不能があれば、行番号があっても拒否する", () => {
  for (const ref of ["test/check.test.ts:2", "kit/check.ts:1", "kit/check.ts:2"]) {
    for (const reason of [
      "根拠不足のため審査できません",
      "テスト未確認のため審査できません。",
      "資料がなく根拠不足です",
      "差分が空のため審査不能",
      "根拠不足で停止。テストは確認できず",
      "テストを確認できなかったため判断保留",
    ]) {
      assert.ok(reviewProblem(approval.replace(ref, ref + " " + reason), current), reason);
      assert.ok(reviewProblem(approval.replace(ref, reason), current), reason);
    }
  }
});

test("判定と説明を分離し、以前からの問題の直後でも独立した不合格行を見落とさない", () => {
  const body = approval.replace("審査環境", "## 以前からの問題\n- kit/old.ts:5 根拠不足でも記録される\n\n審査環境");
  assert.equal(reviewProblem(body, current), null);
  for (const line of ["不合格", "**不合格**", "審査不能", "正しさ 不合格", "要件 審査できません", "- 不合格"]) {
    assert.ok(reviewProblem(body.replace("審査環境", line + "\n審査環境"), current), line);
  }
  for (const note of ["根拠不足で停止するテストを確認", "審査不能時に合格を記録しないことをテストで確認"]) {
    const withNote = approval.replace("審査環境", "## 確認内容\n- test/check.test.ts:2 " + note + "\n審査環境");
    assert.equal(reviewProblem(withNote, current), null);
  }
});

// 週 1 回の定期の起動（kit/weekly.mjs）の判定と、Claude Code に渡す指示の文（kit/weekly.ts）
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { test } from "node:test";
import { WEEKLY_PROMPT, weeklyStep } from "../kit/weekly.ts";

test("kit/attention.mjs が 0（処理するものがある）のときだけ、Claude Code を起動する", () => {
  assert.equal(weeklyStep(0), "start");
});

test("kit/attention.mjs が 1（何も無い）なら、Claude Code を起動せずに正常に終える", () => {
  assert.equal(weeklyStep(1), "skip");
});

test("kit/attention.mjs が 2（調べられない）・ほかの値・起動できない（null）なら、Claude Code を起動せずに失敗で終える", () => {
  for (const status of [2, 3, 127, null]) assert.equal(weeklyStep(status), "stop", String(status));
});

test("指示の文は、審査とマージの手順（/pr-merge）と、既定ブランチの CI が赤のときの手順（/issue-run の手順 1）を読ませる", () => {
  assert.match(WEEKLY_PROMPT, /`\.agents\/skills\/pr-merge\/SKILL\.md`/);
  assert.match(WEEKLY_PROMPT, /`\.agents\/skills\/issue-run\/SKILL\.md` の手順 1/);
  assert.match(WEEKLY_PROMPT, /Dependabot の PR/);
  assert.match(WEEKLY_PROMPT, /既定ブランチの CI/);
  assert.match(WEEKLY_PROMPT, /週次の変異テスト/);
  assert.match(WEEKLY_PROMPT, /人の承認が要る PR/);
  assert.match(WEEKLY_PROMPT, /PR コメント/);
});

test("指示の文に書いたリポジトリのパスは、すべて実在する（名前を変えたら、指示も直す）", () => {
  // `…` の中の、.agents/・.claude/・kit/ で始まる語（コマンドの引数も）
  const paths = [...WEEKLY_PROMPT.matchAll(/`[^`]*`/g)].flatMap(
    (m) => m[0].match(/(?:\.agents|\.claude|kit)\/[^`\s]+/g) ?? [],
  );
  assert.deepEqual(
    [...paths].sort(),
    [".agents/skills/issue-run/SKILL.md", ".agents/skills/pr-merge/SKILL.md", "kit/attention.mjs"],
    "指示の文のパスを拾える",
  );
  for (const path of paths) assert.ok(existsSync(path), `${path} が無い`);
});

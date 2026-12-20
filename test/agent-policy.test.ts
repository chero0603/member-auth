// 依存を変える npm のコマンドを、.claude/settings.json の permissions.ask に当てて人に尋ねるか（.claude/hooks/agent-policy.mjs
// の shellDecision。Claude Code は同じ規則を自分で当て、Copilot・Codex はフックがこの判定で尋ねるか止める。#340）
import assert from "node:assert/strict";
import { test } from "node:test";
import { shellDecision } from "../.claude/hooks/agent-policy.mjs";

/** 依存を追加・削除・更新する npm のコマンドと、その別名（npm 11 の `npm <コマンド> --help` の aliases） */
const DEPENDENCY_COMMANDS = {
  install: ["add", "i", "in", "ins", "inst", "insta", "instal", "isnt", "isnta", "isntal", "isntall"],
  uninstall: ["unlink", "remove", "rm", "r", "un"],
  update: ["u", "up", "upgrade", "udpate"],
};

test("依存を追加・削除・更新する npm のコマンドは、別名でも、引数が無くても、前に npm の設定（--prefix など）を付けても ask", () => {
  for (const [command, aliases] of Object.entries(DEPENDENCY_COMMANDS)) {
    for (const word of [command, ...aliases]) {
      for (const plain of [
        `npm ${word}`,
        `npm ${word} zod`,
        `npm ${word} -D zod`,
        `npm --prefix kit ${word}`,
        `npm --prefix=kit ${word} zod`,
        `npm -C kit ${word} zod`,
        `npm -w kit ${word}`,
        `npm --save-dev ${word} zod`,
      ]) {
        assert.equal(shellDecision(plain), "ask", plain);
      }
    }
  }
});

test("依存を変えない npm のコマンド（確かめ・入れ直し・一覧・スクリプト）は、--prefix を付けても ask にしない", () => {
  for (const plain of [
    "npm test",
    "npm run check",
    "npm run -s check",
    "npm run check:fast",
    "npm ci",
    "npm ls",
    "npm ls zod",
    "npm view hono version",
    "npm --prefix kit test",
    "npm --prefix kit run check",
    "npm --prefix kit ci",
    "npm -C kit ls zod",
  ]) {
    assert.equal(shellDecision(plain), "allow", plain);
  }
});

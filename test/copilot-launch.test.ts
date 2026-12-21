import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

test("Copilot の起動例は Issue 番号と承認範囲を一つのプロンプトで渡す", () => {
  const guide = readFileSync("docs/dev-process.md", "utf8");
  const examples = [...guide.matchAll(/^copilot --assisted-approval -p '([^']+)'$/gm)];
  assert.equal(examples.length, 1);
  const prompt = examples[0]?.[1] ?? "";
  assert.match(prompt, /^\/issue-run <番号>\s/);
  for (const operation of ["承認", "commit", "push", "review-input.mjs", "merge.mjs", "explain-publish.mjs"]) {
    assert.ok(prompt.includes(operation), operation);
  }
});

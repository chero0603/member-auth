// 3 つの CLI（Claude Code・Codex CLI・Copilot CLI）が同じスキルを読む置き方（#291）。スキルの本体は .agents/skills/（Codex と
// Copilot が読む）に置き、Claude Code が読む .claude/skills はそこを指すリンクにする。人が打ったときだけ使うスキルは、Claude Code と
// Copilot が読む frontmatter の disable-model-invocation と、Codex が読む agents/openai.yaml の両方で指定する
import assert from "node:assert/strict";
import { existsSync, lstatSync, readdirSync, readFileSync, readlinkSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const SKILLS = join(ROOT, ".agents/skills");
const skills = () => readdirSync(SKILLS).sort((a, b) => a.localeCompare(b));

test(".claude/skills は ../.agents/skills を指すシンボリックリンク（Claude Code は .claude/skills だけを読む）", () => {
  const link = join(ROOT, ".claude/skills");
  assert.ok(lstatSync(link).isSymbolicLink(), ".claude/skills がリンクではない");
  assert.equal(readlinkSync(link), "../.agents/skills");
});

/** #291 で .claude/skills から移したスキル（スキルを足しても、これらは残る） */
const MOVED = ["explain-changes", "issue-loop", "issue-new", "issue-run", "pr-merge", "process-review"];

test("スキルは、どれも .agents/skills/<名前>/SKILL.md にある（移した 6 つも、そのほかも）", () => {
  for (const name of MOVED) assert.ok(skills().includes(name), `${name} が .agents/skills に無い`);
  for (const name of skills()) assert.ok(existsSync(join(SKILLS, name, "SKILL.md")), `${name}/SKILL.md が無い`);
});

/** SKILL.md の frontmatter で、人が打ったときだけ使う（disable-model-invocation: true）と指定しているか */
const manualForClaude = (name: string) => {
  const head = /^---\n([\s\S]*?)\n---\n/.exec(readFileSync(join(SKILLS, name, "SKILL.md"), "utf8"))?.[1] ?? "";
  return /^disable-model-invocation:\s*true\s*$/m.test(head);
};
/** Codex の agents/openai.yaml で、AI が自分から使わない（policy.allow_implicit_invocation: false）と指定しているか */
const manualForCodex = (name: string) => {
  const file = join(SKILLS, name, "agents/openai.yaml");
  return (
    existsSync(file) &&
    /^policy:\n(?:[ \t]+.*\n)*?[ \t]+allow_implicit_invocation:\s*false\s*$/m.test(readFileSync(file, "utf8"))
  );
};

test("人が打ったときだけ使うスキルは、disable-model-invocation と Codex の agents/openai.yaml の両方で指定する（どちらか一方だけなら落ちる）", () => {
  assert.ok(skills().some(manualForClaude), "人が打ったときだけ使うスキルが無い");
  for (const name of skills()) {
    assert.equal(
      manualForCodex(name),
      manualForClaude(name),
      `${name}: Claude Code・Copilot 向けと Codex 向けの指定が違う`,
    );
  }
});

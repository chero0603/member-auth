// 3 つの CLI（Claude Code・Codex CLI・Copilot CLI）が同じスキルを読む置き方（#291）。スキルの本体は .agents/skills/（Codex と
// Copilot が読む）に置き、Claude Code が読む .claude/skills はそこを指すリンクにする。人が打ったときだけ使うスキルは、Claude Code と
// Copilot が読む frontmatter の disable-model-invocation と、Codex が読む agents/openai.yaml の両方で指定する。
// フックは、Claude Code と Copilot が .claude/settings.json から、Codex が .codex/hooks.json から読む（#292）。どちらも同じ
// .claude/hooks/ のスクリプトを同じ出来事で呼ぶ
// 審査役は .claude/agents/ の 1 か所に置き、Claude Code と Copilot がサブエージェントとして、Codex が scripts/codex-review.mjs の
// --agent で同じ本文を動かす（#293）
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

type Wiring = Map<string, { matcher: string; scripts: string[] }[]>;
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const listOf = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
/** フックの設定（hooks の欄）を、出来事ごとの matcher と呼ぶスクリプト（.claude/hooks/ の名前）の一覧にする */
const wiring = (file: string): Wiring => {
  const json: unknown = JSON.parse(readFileSync(join(ROOT, file), "utf8"));
  assert.ok(isRecord(json) && isRecord(json["hooks"]), `${file} に hooks が無い`);
  const result: Wiring = new Map();
  for (const [event, groups] of Object.entries(json["hooks"])) {
    assert.ok(Array.isArray(groups), `${file} の ${event}`);
    result.set(
      event,
      listOf(groups).map((group) => {
        assert.ok(isRecord(group), `${file} の ${event}`);
        const commands = listOf(group["hooks"]).map((hook) => (isRecord(hook) ? String(hook["command"]) : ""));
        return {
          matcher: typeof group["matcher"] === "string" ? group["matcher"] : "",
          scripts: commands.map((command) => /\.claude\/hooks\/([\w-]+\.mjs)/.exec(command)?.[1] ?? command),
        };
      }),
    );
  }
  return result;
};
const scriptsOf = (w: Wiring, event: string) => [...new Set((w.get(event) ?? []).flatMap((g) => g.scripts))].sort();
/** その出来事で script を呼ぶまとまりの matcher（無ければ undefined） */
const matcherOf = (w: Wiring, event: string, script: string) =>
  w.get(event)?.find((g) => g.scripts.includes(script))?.matcher;

/** Codex に無い出来事（公式の資料の一覧に無い）。Codex では、道具の失敗も PostToolUse で届く */
const NOT_IN_CODEX = new Set(["PostToolUseFailure"]);

test("フックは、.claude/settings.json（Claude Code・Copilot）と .codex/hooks.json（Codex）で、同じ出来事に同じスクリプトを呼ぶ", () => {
  const claude = wiring(".claude/settings.json");
  const codex = wiring(".codex/hooks.json");
  for (const event of new Set([...claude.keys(), ...codex.keys()])) {
    if (NOT_IN_CODEX.has(event))
      assert.ok(!codex.has(event), `Codex に無い出来事 ${event} を .codex/hooks.json に書いている`);
    else assert.deepEqual(scriptsOf(codex, event), scriptsOf(claude, event), `${event} で呼ぶスクリプトが違う`);
  }
  // 日本語のリマインダーは、道具を使った後（失敗も）に毎回
  for (const event of ["PostToolUse", "PostToolUseFailure"])
    assert.equal(matcherOf(claude, event, "ja-reminder.mjs"), "");
  assert.equal(matcherOf(codex, "PostToolUse", "ja-reminder.mjs"), "");
  // 秘密の値のファイルの拒否は、ファイルを開く道具に当てる（Copilot は matcher を名前全体に当てる正規表現として読む）
  const files = new RegExp(`^(?:${matcherOf(claude, "PreToolUse", "private-files.mjs")})$`);
  for (const tool of ["Read", "Edit", "Write", "Grep", "Glob"]) assert.match(tool, files);
  assert.match("apply_patch", new RegExp(matcherOf(codex, "PreToolUse", "private-files.mjs") ?? "(?!)"));
});

/** /pr-merge が使う審査役 */
const REVIEWERS = ["reviewer", "security-reviewer"];

test("審査役は .claude/agents/ の 1 か所にだけ置き（Copilot も同じファイルを読む）、道具は読み取りだけ（Read・Grep・Glob）", () => {
  for (const name of REVIEWERS) {
    const head =
      /^---\n([\s\S]*?)\n---\n/.exec(readFileSync(join(ROOT, ".claude/agents", `${name}.md`), "utf8"))?.[1] ?? "";
    assert.match(head, new RegExp(`^name: ${name}$`, "m"));
    assert.match(head, /^tools: Read, Grep, Glob$/m, `${name} の道具が読み取りだけでない`);
    // Copilot は .github/agents/ を先に読むので、同じ名前の写しがあると、そちらが使われる
    for (const copy of [`.github/agents/${name}.md`, `.github/agents/${name}.agent.md`, `.codex/agents/${name}.toml`]) {
      assert.ok(!existsSync(join(ROOT, copy)), `${copy} がある`);
    }
  }
});

// 3 つの CLI（Claude Code・Codex CLI・Copilot CLI）が同じスキルを読む置き方（#291）。スキルの本体は .agents/skills/（Codex と
// Copilot が読む）に置き、Claude Code が読む .claude/skills はそこを指すリンクにする。人が打ったときだけ使うスキルは、Claude Code と
// Copilot が読む frontmatter の disable-model-invocation と、Codex が読む agents/openai.yaml の両方で指定する。
// フックは、Claude Code と Copilot が .claude/settings.json から、Codex が .codex/hooks.json から読む（#292）。どちらも同じ
// .claude/hooks/ のスクリプトを同じ出来事で呼ぶ
// 審査役は .claude/agents/ の 1 か所に置き、Claude Code と Copilot がサブエージェントとして、Codex が scripts/codex-review.mjs の
// --agent で同じ本文を動かす（#293）
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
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
    assert.doesNotMatch(head, /^model:/m);
    assert.match(head, /^tools: Read, Grep, Glob$/m, `${name} の道具が読み取りだけでない`);
    // Copilot は .github/agents/ を先に読むので、同じ名前の写しがあると、そちらが使われる
    for (const copy of [`.github/agents/${name}.md`, `.github/agents/${name}.agent.md`, `.codex/agents/${name}.toml`]) {
      assert.ok(!existsSync(join(ROOT, copy)), `${copy} がある`);
    }
  }
});

// 権限と終了時の検査は、CLI ごとの入出力（.claude/hooks/agent-io.mjs）と共通の判定（.claude/hooks/agent-policy.mjs）に分けて
// いる（#306）。ここでは、各 CLI の設定に書いたままのフックのコマンドを、その CLI の模擬入力と環境で動かして照合する
type Cli = "claude" | "copilot" | "codex";
const CLIS: Cli[] = ["claude", "copilot", "codex"];
/** CLI がフックに渡す環境（Claude Code は CLAUDE_PROJECT_DIR、Copilot はさらに COPILOT_PROJECT_DIR、Codex はどちらも無い） */
const cliEnv = (cli: Cli, dir: string) =>
  cli === "claude"
    ? [`CLAUDE_PROJECT_DIR=${dir}`]
    : cli === "copilot"
      ? [`CLAUDE_PROJECT_DIR=${dir}`, `COPILOT_PROJECT_DIR=${dir}`]
      : [];
const settingsFile = (cli: Cli) => (cli === "codex" ? ".codex/hooks.json" : ".claude/settings.json");

/** その CLI の設定で、event の tool_name に当たるフックのコマンド（matcher は名前全体に当てる） */
const commandsFor = (cli: Cli, event: string, tool: string) => {
  const json: unknown = JSON.parse(readFileSync(join(ROOT, settingsFile(cli)), "utf8"));
  assert.ok(isRecord(json) && isRecord(json["hooks"]));
  return listOf(json["hooks"][event]).flatMap((group) => {
    if (!isRecord(group)) return [];
    const matcher = typeof group["matcher"] === "string" && group["matcher"] ? group["matcher"] : ".*";
    if (!new RegExp(`^(?:${matcher})$`).test(tool)) return [];
    return listOf(group["hooks"]).flatMap((hook) =>
      isRecord(hook) && typeof hook["command"] === "string" ? [hook["command"]] : [],
    );
  });
};

/** 設定に書いたままのコマンドを、CLI の環境で sh から動かす（テストを動かす CLI の環境変数は消す） */
const runHook = (cli: Cli, command: string, input: unknown, dir = ROOT) =>
  spawnSync(
    "env",
    ["-u", "COPILOT_PROJECT_DIR", "-u", "CLAUDE_PROJECT_DIR", ...cliEnv(cli, dir), "sh", "-c", command],
    { cwd: dir, input: JSON.stringify(input), encoding: "utf8" },
  );

type Decision = { decision: "deny" | "ask" | "defer"; reason: string };
/** PreToolUse のフックの答え。何も返さなければ、CLI 自身の権限の判定に任せる（defer）。実際に確認が出るかは CLI で確かめる */
const decide = (cli: Cli, input: { tool_name: string }): Decision => {
  const commands = commandsFor(cli, "PreToolUse", input.tool_name);
  assert.ok(commands.length, `${cli} に ${input.tool_name} のフックが無い`);
  for (const command of commands) {
    const r = runHook(cli, command, input);
    assert.equal(r.status, 0, r.stderr);
    if (!r.stdout.trim()) continue;
    const out: unknown = JSON.parse(r.stdout);
    assert.ok(isRecord(out), r.stdout);
    const specific = isRecord(out["hookSpecificOutput"]) ? out["hookSpecificOutput"] : out;
    const decision = specific["permissionDecision"];
    const reason = specific["permissionDecisionReason"];
    assert.ok((decision === "deny" || decision === "ask") && typeof reason === "string", r.stdout);
    return { decision, reason };
  }
  return { decision: "defer", reason: "" };
};

const permissions = () => {
  const json: unknown = JSON.parse(readFileSync(join(ROOT, ".claude/settings.json"), "utf8"));
  assert.ok(isRecord(json) && isRecord(json["permissions"]));
  return json["permissions"];
};
test("共有設定は通常の操作を事前許可せず、各 CLI の承認に任せる", () => {
  assert.equal(permissions()["allow"], undefined);
});

const codexPatch = (file: string) => ({
  tool_name: "apply_patch",
  tool_input: {
    command: ["*** Begin Patch", `*** Update File: ${file}`, "@@", "-a", "+b", "*** End Patch"].join("\n"),
  },
  cwd: ROOT,
});
const editInput = (cli: Cli, file: string) =>
  cli === "codex"
    ? codexPatch(file)
    : {
        tool_name: "Edit",
        tool_input:
          cli === "claude"
            ? { file_path: join(ROOT, file), old_string: "a", new_string: "b" }
            : { path: join(ROOT, file), old_str: "a", new_str: "b" },
      };
const shellInput = (command: string) => ({ tool_name: "Bash", tool_input: { command }, cwd: ROOT });

test("保護対象（秘密の値のファイル・本番への操作・直接マージ）は、3 つの CLI のどれでも拒否する", () => {
  for (const cli of CLIS) {
    for (const input of [
      editInput(cli, ".dev.vars"),
      shellInput("npx wrangler deploy"),
      shellInput("cf deploy"),
      shellInput("npx wrangler2 deploy"),
      shellInput("cat .dev.vars"),
      shellInput("gh pr merge 1 --squash"),
    ]) {
      assert.equal(decide(cli, input).decision, "deny", `${cli}: ${JSON.stringify(input)}`);
    }
  }
});

test("セキュリティの審査役は、差分のファイル数を目で数えず、検索の道具で ^diff --git の行を数えて返す（数え違いで /pr-merge が止まらない。#376）", () => {
  const definition = readFileSync(join(ROOT, ".claude/agents/security-reviewer.md"), "utf8");
  const tools = /^tools: (.+)$/m.exec(definition)?.[1]?.split(/,\s*/) ?? [];
  assert.ok(tools.includes("Grep"), "数えるための検索の道具を持つ");
  assert.match(definition, /ファイル数（[^。]*Grep[^。]*`\^diff --git`[^。]*数えた値。目で数えない）/);
  // 判定行の件数も、目で数え直さずに 1 行目と同じ値を使う
  assert.match(definition, /件数は 1 行目の値/);
});

test("Cloudflare のプラグインの MCP の道具は、すべて permissions.deny で拒否する（本番に届く操作は人だけが行う。#344）", () => {
  // MCP の道具はシェルのフックを通らないので、Claude Code 自身の permissions.deny で止める
  assert.ok(listOf(permissions()["deny"]).includes("mcp__plugin_cloudflare_cloudflare__*"));
});

test("依存の変更は、Claude Code は permissions.ask で、Copilot はフックの ask で人に尋ね、ask を返せない Codex では止めて人に頼ませる", () => {
  // Bash の規則が依存を変えるコマンドのどの形に当たるかは、test/agent-policy.test.ts が同じ permissions.ask で確かめる
  const ask = listOf(permissions()["ask"]);
  for (const rule of ["Edit(/package.json)", "Edit(/package-lock.json)"])
    assert.ok(ask.includes(rule), `permissions.ask に ${rule} が無い`);
  for (const input of [
    shellInput("npm install zod"),
    shellInput("cd kit && npm i zod"),
    shellInput("npm uninstall zod"),
    shellInput("npm update"),
    // 別名と、前に npm の設定を付けた形（#340）
    shellInput("npm add zod"),
    shellInput("npm --prefix kit install"),
    shellInput("npm rm zod"),
    shellInput("npm up"),
  ]) {
    // Claude Code は自分の permissions.ask で尋ねるので、フックは答えない（同じ確認を 2 回出さない）
    assert.equal(decide("claude", input).decision, "defer", input.tool_input.command);
    const copilot = decide("copilot", input);
    assert.equal(copilot.decision, "ask", input.tool_input.command);
    assert.match(copilot.reason, /依存/);
    const codex = decide("codex", input);
    assert.equal(codex.decision, "deny", input.tool_input.command);
    assert.match(codex.reason, /人の承認が要る/);
    assert.match(codex.reason, /Codex/);
  }
  for (const file of ["package.json", "package-lock.json"]) {
    assert.equal(decide("claude", editInput("claude", file)).decision, "defer", file);
    assert.equal(decide("copilot", editInput("copilot", file)).decision, "ask", file);
    assert.equal(decide("codex", editInput("codex", file)).decision, "deny", file);
  }
});

test("通常の編集とコマンド（依存を読むだけのものを含む）は、どの CLI でもフックが答えず、CLI 自身の権限の判定に任せる", () => {
  for (const cli of CLIS) {
    for (const input of [
      editInput(cli, "src/app.ts"),
      editInput(cli, "docs/package.json.md"),
      shellInput("git status"),
      shellInput("git commit -F -"),
      shellInput("git push -u origin HEAD"),
      shellInput("gh pr view 1"),
      shellInput("node kit/project.mjs --review-due"),
      shellInput("node kit/metrics.mjs --mutation"),
      shellInput("npm test"),
      shellInput("npm run check"),
      shellInput("npm ci"),
      shellInput("npm ls zod"),
      shellInput("echo npm install"),
    ]) {
      assert.deepEqual(decide(cli, input), { decision: "defer", reason: "" }, `${cli}: ${JSON.stringify(input)}`);
    }
  }
});

/** 検査が必ず失敗する、変更の残った git リポジトリ（kit.config.json は、このリポジトリのものの commands.fast だけを替える） */
const failingRepo = () => {
  const dir = mkdtempSync(join(tmpdir(), "agent-stop-"));
  execFileSync("git", ["init", "-q"], { cwd: dir });
  const config: unknown = JSON.parse(readFileSync(join(ROOT, "kit.config.json"), "utf8"));
  assert.ok(isRecord(config) && isRecord(config["commands"]));
  const commands = { ...config["commands"], fast: `node -e "console.log('検査の出力'); process.exit(1)"` };
  writeFileSync(join(dir, "kit.config.json"), JSON.stringify({ ...config, commands }));
  // 設定に書いたままのコマンドが呼ぶ .claude/hooks/ は、このリポジトリのもの
  symlinkSync(join(ROOT, ".claude"), join(dir, ".claude"));
  return dir;
};

test("終了時の検査が失敗し続けても、続けて止めるのは 3 回までで、上限に達したことを合格のように黙って終えない（CLI ごと）", (t) => {
  for (const cli of CLIS) {
    const dir = failingRepo();
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const [command] = commandsFor(cli, "Stop", "");
    assert.ok(command, `${cli} に Stop のフックが無い`);
    const session = `agent-config-${cli}-${dir.slice(-6)}`;
    const outputs: Record<string, unknown>[] = [];
    let active = false;
    for (let turn = 0; turn < 8; turn++) {
      const r = runHook(cli, command, { session_id: session, stop_hook_active: active, hook_event_name: "Stop" }, dir);
      assert.equal(r.status, 0, r.stderr);
      const out: unknown = r.stdout.trim() ? JSON.parse(r.stdout) : {};
      assert.ok(isRecord(out), r.stdout);
      outputs.push(out);
      if (out["decision"] !== "block") break;
      active = true;
    }
    const retries = outputs.filter((o) => o["decision"] === "block" && String(o["reason"]).endsWith("\n\n検査の出力"));
    assert.equal(retries.length, 3, `${cli}: ${JSON.stringify(outputs)}`);
    const last = outputs.at(-1) ?? {};
    assert.notEqual(last["decision"], "block", `${cli}: 止め続けている`);
    if (cli === "copilot") {
      // Copilot は Stop の systemMessage を人に出さないので、もう 1 回だけ続けさせ、失敗したままであることを報告させる
      const report = outputs.at(-2) ?? {};
      assert.equal(report["decision"], "block", JSON.stringify(outputs));
      assert.match(String(report["reason"]), /失敗したまま/);
      assert.match(String(report["reason"]), /報告/);
    } else {
      assert.equal(outputs.length, 4, `${cli}: ${JSON.stringify(outputs)}`);
      assert.match(String(last["systemMessage"]), /3 回続けて失敗したまま/);
    }
  }
});

test("マージ後の確認は main への切り替えと後始末の成功を待って実行する", () => {
  const skill = readFileSync(join(SKILLS, "pr-merge/SKILL.md"), "utf8");
  assert.ok(skill.includes("node kit/finish-branch.mjs <PR> && node kit/deploy-check.mjs --after-merge <PR> <SHA>"));
});

// Claude Code・Codex CLI・Copilot CLI から呼ぶフック（.claude/hooks/）を、それぞれの CLI が渡す形の入力で実行し、
// 3 つが読める形で答えるかを確かめる。入力の形は 2026-12-19 に 3 つの CLI を動かして記録したもの（Codex の apply_patch は
// 公式の資料）
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const hookPath = (name: string) => join(ROOT, ".claude/hooks", name);

/**
 * フックを実行する。env は足す環境変数。COPILOT_PROJECT_DIR は、テストを Copilot から流しても残らないよう env -u で消す
 * （env は Linux と Mac のどちらにもある。テストの型では process が any になるので、ここでは環境を組み立てない）
 */
const run = (name: string, input: unknown, env: Record<string, string> = {}) =>
  spawnSync(
    "env",
    ["-u", "COPILOT_PROJECT_DIR", ...Object.entries(env).map(([k, v]) => `${k}=${v}`), "node", hookPath(name)],
    { input: typeof input === "string" ? input : JSON.stringify(input), encoding: "utf8" },
  );

/** PreToolUse の答え（止めたなら理由、通したなら null）。答えの形は 3 つの CLI が読む hookSpecificOutput */
const denied = (r: ReturnType<typeof run>) => {
  assert.equal(r.status, 0, r.stderr);
  if (!r.stdout.trim()) return null;
  const out: unknown = JSON.parse(r.stdout);
  assert.ok(typeof out === "object" && out !== null && "hookSpecificOutput" in out, r.stdout);
  const specific = out.hookSpecificOutput;
  assert.ok(typeof specific === "object" && specific !== null);
  assert.ok("hookEventName" in specific && specific.hookEventName === "PreToolUse", r.stdout);
  assert.ok("permissionDecision" in specific && specific.permissionDecision === "deny", r.stdout);
  assert.ok("permissionDecisionReason" in specific && typeof specific.permissionDecisionReason === "string");
  return specific.permissionDecisionReason;
};

const secret = join(ROOT, ".dev.vars");
const patch = (...lines: string[]) => ["*** Begin Patch", ...lines, "*** End Patch"].join("\n");

test("秘密の値のファイル（.claude/settings.json の deny の対象）は、どの CLI の読む・書く・探す道具でも開かせず、理由を返す", () => {
  const inputs = [
    // Claude Code
    { tool_name: "Read", tool_input: { file_path: secret } },
    { tool_name: "Edit", tool_input: { file_path: join(ROOT, ".env"), old_string: "a", new_string: "b" } },
    { tool_name: "Write", tool_input: { file_path: join(ROOT, ".env.local"), content: "x" } },
    { tool_name: "NotebookEdit", tool_input: { notebook_path: join(ROOT, ".dev.vars.prod"), new_source: "x" } },
    { tool_name: "Grep", tool_input: { pattern: "KEY", path: secret } },
    { tool_name: "Read", tool_input: { file_path: join(homedir(), ".config/member-auth/dev.vars") } },
    // ディレクトリそのもの（中の名前の一覧）も
    { tool_name: "Read", tool_input: { file_path: join(homedir(), ".config/member-auth") } },
    // 相対のパスは入力の cwd から。.. を挟んでも同じファイル
    { tool_name: "Read", tool_input: { file_path: "kit/../.dev.vars" }, cwd: ROOT },
    // Copilot（path・paths）
    { tool_name: "Read", tool_input: { path: secret } },
    { tool_name: "Edit", tool_input: { path: secret, old_str: "a", new_str: "b" } },
    { tool_name: "Write", tool_input: { path: secret, file_text: "x" } },
    { tool_name: "Grep", tool_input: { pattern: "KEY", paths: secret } },
    { tool_name: "Grep", tool_input: { pattern: "KEY", paths: [join(ROOT, "README.md"), secret] } },
    // Codex の apply_patch（パッチの中のファイル。cwd から）
    {
      tool_name: "apply_patch",
      tool_input: { command: patch("*** Update File: .dev.vars", "@@", "-a", "+b") },
      cwd: ROOT,
    },
    { tool_name: "apply_patch", tool_input: { command: patch("*** Add File: .env", "+X=1") }, cwd: ROOT },
    { tool_name: "apply_patch", tool_input: { command: patch("*** Delete File: .dev.vars") }, cwd: ROOT },
    {
      tool_name: "apply_patch",
      tool_input: { command: patch("*** Update File: README.md", "*** Move to: .env", "@@", "-a", "+b") },
      cwd: ROOT,
    },
  ];
  for (const input of inputs) {
    assert.match(denied(run("private-files.mjs", input)) ?? "", /秘密の値のファイル/, JSON.stringify(input));
  }
});

test("リポジトリの外にある拒否の対象（~/.config/member-auth/**）を含むディレクトリを起点に、中身を検索させない（ファイル名だけの Glob は通す）", () => {
  for (const input of [
    { tool_name: "Grep", tool_input: { pattern: "KEY", path: homedir() } },
    { tool_name: "Grep", tool_input: { pattern: "KEY", paths: join(homedir(), ".config") } },
    // 起点を書かなければ cwd から
    { tool_name: "Grep", tool_input: { pattern: "KEY" }, cwd: join(homedir(), ".config") },
  ]) {
    assert.match(denied(run("private-files.mjs", input)) ?? "", /秘密の値のファイル/, JSON.stringify(input));
  }
  // リポジトリの中の拒否の対象（.dev.vars など）は .gitignore にあり、Claude Code と Copilot の検索は読まないので、リポジトリ全体の検索は通す
  assert.equal(
    denied(run("private-files.mjs", { tool_name: "Grep", tool_input: { pattern: "KEY", path: ROOT } })),
    null,
  );
  assert.equal(
    denied(run("private-files.mjs", { tool_name: "Glob", tool_input: { pattern: "*", path: homedir() } })),
    null,
  );
});

test("~ から始まるパスは、ホームに展開したパスでも確かめる（道具が ~ を展開しても抜けられない）", () => {
  for (const input of [
    { tool_name: "Read", tool_input: { path: "~/.config/member-auth/dev.vars" }, cwd: ROOT },
    { tool_name: "Grep", tool_input: { pattern: "KEY", path: "~" }, cwd: ROOT },
  ]) {
    assert.match(denied(run("private-files.mjs", input)) ?? "", /秘密の値のファイル/, JSON.stringify(input));
  }
});

test("中身の検索に glob を付けると .gitignore と隠しファイルの除外より強いので、起点の下に拒否の対象があれば、glob を解釈せずに止める（除く指定だけなら通す）", (t) => {
  // フックと deny の一覧と、拒否の対象の試しのファイル（中身は空）を置いた一時的なプロジェクト
  const project = mkdtempSync(join(tmpdir(), "private-files-glob-"));
  t.after(() => rmSync(project, { recursive: true, force: true }));
  mkdirSync(join(project, ".claude/hooks"), { recursive: true });
  for (const name of ["private-files.mjs", "agent-io.mjs", "agent-policy.mjs"])
    copyFileSync(hookPath(name), join(project, ".claude/hooks", name));
  writeFileSync(
    join(project, ".claude/settings.json"),
    JSON.stringify({ permissions: { deny: ["Read(/.dev.vars)", "Read(/.env.*)"] } }),
  );
  for (const name of [".dev.vars", ".env.local"]) writeFileSync(join(project, name), "");
  mkdirSync(join(project, "src"));
  const grep = (args: Record<string, unknown>) => {
    const r = spawnSync("node", [join(project, ".claude/hooks/private-files.mjs")], {
      input: JSON.stringify({ tool_name: "Grep", tool_input: { pattern: "KEY", ...args }, cwd: project }),
      encoding: "utf8",
    });
    return denied(r);
  };
  // ripgrep の glob の文法（先頭の / で起点に固定、{} の中の [,]、\ など）は、まねると違いが抜け道になるので解釈しない
  for (const glob of ["*", "*.ts", "/.dev.vars", "{.dev,x}.vars", "[.]dev.vars", "\\.dev.vars", ["!*.md", "*"]]) {
    assert.match(grep({ glob }) ?? "", /秘密の値のファイル/, String(glob));
    assert.match(grep({ glob, path: project }) ?? "", /秘密の値のファイル/, String(glob));
  }
  assert.equal(grep({ glob: "!*.md" }), null);
  assert.equal(grep({ glob: ["!.dev.vars", "!*.ts"] }), null);
  // glob が無ければ、検索は .gitignore と隠しファイルを読まないので通す。起点の外の対象は関係しない
  assert.equal(grep({}), null);
  assert.equal(grep({ glob: "*", path: join(project, "src") }), null);
  assert.match(grep({ glob: 1 }) ?? "", /確かめられない/);
});

test("シンボリックリンクを通しても、リンクの先が秘密の値のファイルなら開かせない", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "private-files-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  // リポジトリの直下を指すリンクの下の .dev.vars（ファイルがまだ無くても、リンクの先のディレクトリで確かめる）
  symlinkSync(ROOT, join(dir, "repo"));
  for (const input of [
    { tool_name: "Read", tool_input: { file_path: join(dir, "repo/.dev.vars") } },
    { tool_name: "Write", tool_input: { path: join(dir, "repo/.env"), file_text: "x" } },
  ]) {
    assert.match(denied(run("private-files.mjs", input)) ?? "", /秘密の値のファイル/, JSON.stringify(input));
  }
  assert.equal(
    denied(run("private-files.mjs", { tool_name: "Read", tool_input: { path: join(dir, "repo/README.md") } })),
    null,
  );
});

test("秘密の値のファイルでなければ通す（見本の dev.vars.example、ファイルを指さない道具）", () => {
  const inputs = [
    { tool_name: "Read", tool_input: { file_path: join(ROOT, "dev.vars.example") } },
    { tool_name: "Read", tool_input: { path: join(ROOT, "src") } },
    { tool_name: "Edit", tool_input: { path: join(ROOT, "README.md"), old_str: "a", new_str: "b" } },
    { tool_name: "Read", tool_input: { file_path: join(homedir(), ".config/other/dev.vars") } },
    { tool_name: "Glob", tool_input: { pattern: "**/*.ts" } },
    { tool_name: "Grep", tool_input: { pattern: "dev.vars" } },
    { tool_name: "apply_patch", tool_input: { command: patch("*** Add File: docs/env.md", "+x") }, cwd: ROOT },
  ];
  for (const input of inputs) assert.equal(denied(run("private-files.mjs", input)), null, JSON.stringify(input));
});

test("入力が読めなければ、秘密の値のファイルかを確かめられないので止める", () => {
  for (const input of [
    "読めない入力",
    { tool_name: "Read" },
    { tool_name: "Read", tool_input: { file_path: 1 } },
    { tool_name: "Grep", tool_input: { paths: [secret, null] } },
    { tool_name: "apply_patch", tool_input: { patch: "x" } },
    // 知っているキーが無い（CLI の更新で名前が変わったなど）。ファイルを指さずに使える Grep・Glob 以外
    { tool_name: "Read", tool_input: { filePath: secret } },
    { tool_name: "Write", tool_input: { file: "x", content: "y" } },
    { tool_name: "apply_patch", tool_input: { command: "*** Begin Patch\n*** End Patch" } },
  ]) {
    assert.match(denied(run("private-files.mjs", input)) ?? "", /確かめられない/, JSON.stringify(input));
  }
});

test("マージの関門は、止めるとき 3 つの CLI が理由を出せる形で答える", () => {
  const reason = denied(
    run("merge-gate.mjs", { tool_name: "Bash", tool_input: { command: "gh pr merge 9 --squash" } }),
  );
  assert.match(reason ?? "", /node kit\/merge\.mjs/);
  assert.equal(denied(run("merge-gate.mjs", { tool_name: "Bash", tool_input: { command: "git status" } })), null);
});

test("Cloudflare の cf CLI と、wrangler の別名の wrangler2 は、本番に届く操作を含むので止め、名前が似ているだけのコマンドは通す（#344）", () => {
  const shell = (command: string) => denied(run("merge-gate.mjs", { tool_name: "Bash", tool_input: { command } }));
  for (const command of [
    "cf deploy",
    "cf auth login",
    "npx cf dev",
    "cf",
    "/usr/local/bin/cf deploy",
    "wrangler2 deploy",
    "npx wrangler2 deploy",
    "npx wrangler2 secret put X",
  ])
    assert.match(shell(command) ?? "", /拒否設定/, command);
  for (const command of [
    "cfssl version",
    "npx wrangler types",
    "grep -n 'cf deploy' docs/production.md",
    "git commit -m 'cf deploy と wrangler2 deploy を拒否する'",
  ])
    assert.equal(shell(command), null, command);
});

test("シェルから秘密の値のファイルを読むコマンドは止め、名前の後に英字が続く別の語（.environments など）は通す（#404）", () => {
  const shell = (command: string) => denied(run("merge-gate.mjs", { tool_name: "Bash", tool_input: { command } }));
  for (const command of [
    "cat .env",
    "cat ./.env",
    "cat .env.local",
    "cat .env-prod",
    "cat .env_backup",
    "cat .envrc",
    "source .env && npm test",
    "cat .dev.vars",
    "cat .dev.vars.prod",
    "grep KEY= .env",
    "ls ~/.config/member-auth",
    "cat ~/.config/member-auth/dev.vars",
    `cat ${join(homedir(), ".config/member-auth/dev.vars")}`,
  ])
    assert.match(shell(command) ?? "", /秘密の値のファイル/, command);
  for (const command of [
    "gh api repos/o/r/environments --jq '.environments[].name'",
    "jq '.environment' wrangler.json",
    "cat dev.vars.example",
  ])
    assert.equal(shell(command), null, command);
});

test("名前の途中までの拒否の規則（.env.* だけの移植先など）は、シェルから読むときも続きが何でも止める（#404）", (t) => {
  const project = mkdtempSync(join(tmpdir(), "merge-gate-rules-"));
  t.after(() => rmSync(project, { recursive: true, force: true }));
  mkdirSync(join(project, ".claude/hooks"), { recursive: true });
  mkdirSync(join(project, "kit"));
  for (const name of ["merge-gate.mjs", "agent-io.mjs", "agent-policy.mjs", "shell-commands.mjs"])
    copyFileSync(hookPath(name), join(project, ".claude/hooks", name));
  copyFileSync(join(ROOT, "kit/gate.ts"), join(project, "kit/gate.ts"));
  writeFileSync(join(project, ".claude/settings.json"), JSON.stringify({ permissions: { deny: ["Read(/.env.*)"] } }));
  const shell = (command: string) =>
    denied(
      spawnSync("node", [join(project, ".claude/hooks/merge-gate.mjs")], {
        input: JSON.stringify({ tool_name: "Bash", tool_input: { command } }),
        encoding: "utf8",
      }),
    );
  assert.match(shell("cat .env.local") ?? "", /秘密の値のファイル/);
  assert.equal(shell("cat .environments"), null);
});

test("git clean は、最初の引数が -n か --dry-run の確認だけの実行を通し、ほかはすべて止める。clean という名前だけの語では止めない（#404）", () => {
  const shell = (command: string) => denied(run("merge-gate.mjs", { tool_name: "Bash", tool_input: { command } }));
  for (const command of [
    "git clean -f",
    "git clean -fd",
    "git clean -xdf",
    "git clean -Xdf src",
    "git clean -d -x -f",
    "git clean --force -d",
    "git clean --forc",
    "git clean -dfe.local",
    "git clean -den",
    "git clean -f -e -n",
    "git clean",
    "git -C kit clean -df",
    "git -c clean.requireForce=false clean",
    "cd kit && git clean -df",
  ])
    assert.match(shell(command) ?? "", /git clean -n/, command);
  for (const command of [
    "git clean -n",
    "git clean -nd src/features",
    "git clean -xdn",
    "git clean --dry-run -d",
    "git clean -n -- foo.txt",
    "git clean -nefoo",
    "git -C kit clean -n",
    "git switch clean",
    "git add clean",
    "git log --grep clean",
  ])
    assert.equal(shell(command), null, command);
});

const REMINDER = /ユーザー向けの進捗報告・要約は日本語で書くこと/;

test("日本語のリマインダーは、Claude Code と Codex には hookSpecificOutput で、出来事の名前を添えて返す", () => {
  for (const event of ["PostToolUse", "PostToolUseFailure"]) {
    const r = run("ja-reminder.mjs", { hook_event_name: event, tool_name: "Bash", tool_input: { command: "ls" } });
    assert.equal(r.status, 0, r.stderr);
    const out: unknown = JSON.parse(r.stdout);
    // Codex は知らない欄がある出力を失敗にするので、ほかの欄を足さない
    assert.ok(typeof out === "object" && out !== null && Object.keys(out).join() === "hookSpecificOutput", r.stdout);
    assert.ok("hookSpecificOutput" in out);
    const specific = out.hookSpecificOutput;
    assert.ok(typeof specific === "object" && specific !== null);
    assert.deepEqual(Object.keys(specific).sort(), ["additionalContext", "hookEventName"]);
    assert.ok("hookEventName" in specific && specific.hookEventName === event, r.stdout);
    assert.match(r.stdout, REMINDER);
  }
});

test("日本語のリマインダーは、Copilot（COPILOT_PROJECT_DIR がある）には一番外の additionalContext で返す", () => {
  const r = run(
    "ja-reminder.mjs",
    { hook_event_name: "PostToolUse", tool_name: "Bash" },
    { COPILOT_PROJECT_DIR: ROOT },
  );
  assert.equal(r.status, 0, r.stderr);
  const out: unknown = JSON.parse(r.stdout);
  assert.ok(typeof out === "object" && out !== null && "additionalContext" in out, r.stdout);
  assert.match(String(out.additionalContext), REMINDER);
});

test("終了時の検査は、失敗を出力付きで知らせて直させ、通れば数え直す。直せないまま続けて失敗すれば、合格のように終えない", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "stop-recover-"));
  const session = `agent-hooks-${dir.slice(-6)}`;
  t.after(() => {
    rmSync(dir, { recursive: true, force: true });
    rmSync(join(tmpdir(), `kit-stop-${session}`), { force: true });
  });
  execFileSync("git", ["init", "-q"], { cwd: dir });
  const config: unknown = JSON.parse(readFileSync(join(ROOT, "kit.config.json"), "utf8"));
  assert.ok(typeof config === "object" && config !== null && "commands" in config);
  const commands = config.commands;
  assert.ok(typeof commands === "object" && commands !== null);
  // fixed があれば通り、無ければ出力を出して失敗する検査
  const fast = `node -e "if (require('node:fs').existsSync('fixed')) process.exit(0); console.log('検査の出力'); process.exit(1)"`;
  writeFileSync(join(dir, "kit.config.json"), JSON.stringify({ ...config, commands: { ...commands, fast } }));
  const stop = (active: boolean) => {
    const r = run(
      "stop-check.mjs",
      { session_id: session, stop_hook_active: active, hook_event_name: "Stop" },
      { CLAUDE_PROJECT_DIR: dir },
    );
    assert.equal(r.status, 0, r.stderr);
    const out: unknown = r.stdout.trim() ? JSON.parse(r.stdout) : {};
    assert.ok(typeof out === "object" && out !== null && !Array.isArray(out), r.stdout);
    return new Map(Object.entries(out));
  };
  const retry = (out: ReturnType<typeof stop>) => {
    assert.equal(out.get("decision"), "block", JSON.stringify([...out]));
    assert.match(String(out.get("reason")), /が失敗しています。原因を直してから終えてください/);
    assert.match(String(out.get("reason")), /検査の出力/);
  };

  // 失敗: 出力を添えて直させる
  retry(stop(false));
  retry(stop(true));
  // 復旧: 通れば止めない
  writeFileSync(join(dir, "fixed"), "");
  assert.equal(stop(true).size, 0);
  // 再び失敗したときは、前の失敗を数えずに、もう一度 3 回まで直させる
  rmSync(join(dir, "fixed"));
  for (let i = 0; i < 3; i++) retry(stop(true));
  // 連続失敗: 上限を超えたら止め続けず、失敗したまま終わったことを人に知らせる
  const last = stop(true);
  assert.notEqual(last.get("decision"), "block", JSON.stringify([...last]));
  assert.match(String(last.get("systemMessage")), /3 回続けて失敗したまま終わりました/);
});

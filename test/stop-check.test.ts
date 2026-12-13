// Stop フック（.claude/hooks/stop-check.mjs）が、変更が残っているときに kit.config.json の commands.check を動かし、
// 設定を読めないときも止めるか。一時的な git リポジトリを CLAUDE_PROJECT_DIR にして、フックを実行する
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const HOOK = fileURLToPath(new URL("../.claude/hooks/stop-check.mjs", import.meta.url));
const CONFIG = fileURLToPath(new URL("../kit.config.json", import.meta.url));

/** このリポジトリの kit.config.json の commands.check を check に替えて置いた、変更が残っている git リポジトリ */
function repo(check: string | null): string {
  const dir = mkdtempSync(join(tmpdir(), "stop-check-"));
  execFileSync("git", ["init", "-q"], { cwd: dir });
  const config: unknown = JSON.parse(readFileSync(CONFIG, "utf8"));
  assert.ok(typeof config === "object" && config !== null && "commands" in config);
  const commands = config.commands;
  assert.ok(typeof commands === "object" && commands !== null);
  if (check === null) writeFileSync(join(dir, "kit.config.json"), "{ 壊れた JSON");
  else writeFileSync(join(dir, "kit.config.json"), JSON.stringify({ ...config, commands: { ...commands, check } }));
  writeFileSync(join(dir, "changed.txt"), "まだコミットしていない変更\n");
  return dir;
}

/** dir を CLAUDE_PROJECT_DIR にして、フックに Stop の入力を渡して実行する */
const stop = (dir: string) =>
  spawnSync("sh", ["-c", 'CLAUDE_PROJECT_DIR="$0" exec node "$1"', dir, HOOK], {
    input: JSON.stringify({ session_id: `test-${dir.slice(-6)}`, stop_hook_active: false }),
    encoding: "utf8",
  });

test("変更が残っていて検査が通れば、止めない", (t) => {
  const dir = repo("true");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  assert.equal(stop(dir).status, 0);
});

test("変更が残っていて検査が失敗すれば、出力を添えて止める（終了コード 2）", (t) => {
  const dir = repo("echo 検査の出力 && false");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const r = stop(dir);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /が失敗しています/);
  assert.match(r.stderr, /検査の出力/);
});

test("kit.config.json を読めないときも、検査を動かさずに終わらせず、理由を出して止める（終了コード 2）", (t) => {
  const dir = repo(null);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const r = stop(dir);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /kit\.config\.json から読めない/);
});

test("変更が残っていなければ、設定を読まずに止めない", (t) => {
  const dir = repo(null);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  copyFileSync(join(dir, "kit.config.json"), join(dir, "kit.config.json.bak"));
  execFileSync("git", ["add", "."], { cwd: dir });
  execFileSync("git", ["-c", "user.name=test", "-c", "user.email=test@example.com", "commit", "-q", "-m", "init"], {
    cwd: dir,
  });
  assert.equal(stop(dir).status, 0);
});

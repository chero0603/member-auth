// Stop フック（.claude/hooks/stop-check.mjs）が、変更が残っているときに kit.config.json の commands.fast を動かし、
// 失敗したら作業を続けさせるか（3 つの CLI が従う {"decision":"block","reason"} の JSON で答える）。設定を読めないときも止めるか。再現テストの途中は検査しないか。一時的な git リポジトリを CLAUDE_PROJECT_DIR にして、
// フックを実行する
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const HOOK = fileURLToPath(new URL("../.claude/hooks/stop-check.mjs", import.meta.url));
const CONFIG = fileURLToPath(new URL("../kit.config.json", import.meta.url));

/** このリポジトリの kit.config.json の commands.fast を check に替えて置いた、変更が残っている git リポジトリ */
function repo(check: string | null): string {
  const dir = mkdtempSync(join(tmpdir(), "stop-check-"));
  execFileSync("git", ["init", "-q"], { cwd: dir });
  const config: unknown = JSON.parse(readFileSync(CONFIG, "utf8"));
  assert.ok(typeof config === "object" && config !== null && "commands" in config);
  const commands = config.commands;
  assert.ok(typeof commands === "object" && commands !== null);
  if (check === null) writeFileSync(join(dir, "kit.config.json"), "{ 壊れた JSON");
  else
    writeFileSync(join(dir, "kit.config.json"), JSON.stringify({ ...config, commands: { ...commands, fast: check } }));
  writeFileSync(join(dir, "changed.txt"), "まだコミットしていない変更\n");
  return dir;
}

/** dir を CLAUDE_PROJECT_DIR にして、フックに Stop の入力を渡して実行する */
/**
 * dir を CLAUDE_PROJECT_DIR にして、フックに Stop の入力を渡して実行する。CLAUDE_PROJECT_DIR は、テストを動かしている
 * 環境（Claude Code の Stop フックから流すとき）の値を上書きするため、起動用のスクリプトの中で決めてからフックを読み込む
 * （どの OS でも node だけで動く。テストの型では process が any になるので、ここでは書かない）
 */
const stop = (dir: string) => {
  // 起動用のスクリプトは、確かめる git リポジトリの外に置く（中に置くと、未コミットの変更として数えられる）
  const launchDir = mkdtempSync(join(tmpdir(), "stop-check-launch-"));
  const launcher = join(launchDir, "launch-hook.mjs");
  writeFileSync(
    launcher,
    `process.env.CLAUDE_PROJECT_DIR = ${JSON.stringify(dir)};\nawait import(${JSON.stringify(pathToFileURL(HOOK).href)});\n`,
  );
  try {
    return spawnSync("node", [launcher], {
      input: JSON.stringify({ session_id: `test-${dir.slice(-6)}`, stop_hook_active: false }),
      encoding: "utf8",
    });
  } finally {
    rmSync(launchDir, { recursive: true, force: true });
  }
};

/** 作業を続けさせた理由（{"decision":"block","reason"}）。続けさせないなら null */
const kept = (r: ReturnType<typeof stop>) => {
  assert.equal(r.status, 0, r.stderr);
  const out: unknown = r.stdout.trim() ? JSON.parse(r.stdout) : {};
  assert.ok(typeof out === "object" && out !== null);
  if (!("decision" in out)) return null;
  assert.equal(out.decision, "block", r.stdout);
  assert.ok("reason" in out && typeof out.reason === "string", r.stdout);
  return out.reason;
};

test("変更が残っていて検査が通れば、止めない", (t) => {
  // 検査のコマンドは node で書く（sh にも Windows の cmd にもある書き方）
  const dir = repo('node -e "process.exit(0)"');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  assert.equal(kept(stop(dir)), null);
});

test("変更が残っていて検査が失敗すれば、出力を添えて作業を続けさせる", (t) => {
  const dir = repo(`node -e "console.log('検査の出力'); process.exit(1)"`);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const reason = kept(stop(dir));
  assert.match(reason ?? "", /が失敗しています/);
  assert.match(reason ?? "", /検査の出力/);
});

test("止めるときの文面は、説明しただけでは終えられないことと、上限（3 回）での扱いを伝える", (t) => {
  const dir = repo(`node -e "process.exit(1)"`);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const reason = kept(stop(dir)) ?? "";
  assert.match(reason, /3 回/);
  assert.match(reason, /説明しただけでは終えられません/);
  assert.match(reason, /上限.*知らせて終わります/);
  assert.doesNotMatch(reason, /説明して終えてください/);
});

test("kit.config.json を読めないときも、検査を動かさずに終わらせず、理由を出して作業を続けさせる", (t) => {
  const dir = repo(null);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  assert.match(kept(stop(dir)) ?? "", /kit\.config\.json から読めない/);
});

test("再現テストの途中（目印のプロセスが動いている）は、作業ツリーを検査せずに止めない。目印のプロセスが終わっていれば検査する", (t) => {
  const dir = repo(`node -e "console.log('検査の出力'); process.exit(1)"`);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  // kit/review-input.mjs が変異を当てるあいだ、git の管理場所の kit-mutation.pid に、自分のプロセスの番号を書く
  const marker = join(dir, ".git", "kit-mutation.pid");
  const running = spawn("node", ["-e", "setTimeout(() => {}, 60000)"]);
  t.after(() => running.kill());
  writeFileSync(marker, String(running.pid));
  const during = stop(dir);
  assert.equal(kept(during), null);
  assert.match(during.stdout, /再現テストの途中なので、検査を飛ばしました/);

  const ended = spawnSync("node", ["-e", ""]);
  writeFileSync(marker, String(ended.pid));
  // 途中で切れて目印が残っても、検査は止まったままにしない
  assert.match(kept(stop(dir)) ?? "", /検査の出力/);
});

test("変更が残っていなければ、設定を読まずに止めない", (t) => {
  const dir = repo(null);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  copyFileSync(join(dir, "kit.config.json"), join(dir, "kit.config.json.bak"));
  execFileSync("git", ["add", "."], { cwd: dir });
  execFileSync("git", ["-c", "user.name=test", "-c", "user.email=test@example.com", "commit", "-q", "-m", "init"], {
    cwd: dir,
  });
  assert.equal(kept(stop(dir)), null);
});

// worktree の準備（kit/worktree-setup.mjs）とブランチの作り方（kit/start-branch.mjs）。
// 判定は kit/worktree.ts。一時的な git リポジトリと worktree を作り、その中でスクリプトを実行する
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { copyPlan, includeEntries } from "../kit/worktree.ts";

const SETUP = fileURLToPath(new URL("../kit/worktree-setup.mjs", import.meta.url));
const START = fileURLToPath(new URL("../kit/start-branch.mjs", import.meta.url));
const CONFIG = fileURLToPath(new URL("../kit.config.json", import.meta.url));

/** dir のリポジトリで git を動かす（コミットの名前は仮のもの） */
const git = (dir: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=test", "-c", "user.email=test@example.com", ...args], {
    cwd: dir,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  });

test(".worktreeinclude は、1 行に 1 つのパス。空の行と # の行は読まない", () => {
  assert.deepEqual(includeEntries("# 説明\n\n.claude/settings.local.json\n  ./local.txt  \n/abs.txt\n"), [
    ".claude/settings.local.json",
    "local.txt",
    "abs.txt",
  ]);
});

test("写すのは、元の作業ツリーにあり、git が管理しておらず、写す先にまだ無い、秘密の値でないファイルだけ", () => {
  const plan = copyPlan(
    [".claude/settings.local.json", "tracked.txt", "missing.txt", "exists.txt", ".env", ".dev.vars.prod", "../out.txt"],
    {
      tracked: (p) => p === "tracked.txt",
      inSource: (p) => p !== "missing.txt",
      inTarget: (p) => p === "exists.txt",
    },
  );
  assert.deepEqual(
    plan.map((d) => `${d.path} ${d.copy ? "写す" : "写さない"}`),
    [
      ".claude/settings.local.json 写す",
      "tracked.txt 写さない",
      "missing.txt 写さない",
      "exists.txt 写さない",
      ".env 写さない",
      ".dev.vars.prod 写さない",
      "../out.txt 写さない",
    ],
  );
  assert.match(plan.find((d) => d.path === ".env")?.reason ?? "", /秘密の値/);
  assert.match(plan.find((d) => d.path === "tracked.txt")?.reason ?? "", /git が管理/);
});

/** main に kit.config.json（依存を入れるコマンドは何もしない）と .worktreeinclude があるリポジトリと、その worktree */
function repoWithWorktree(): { main: string; worktree: string; cleanup: () => void } {
  const base = mkdtempSync(join(tmpdir(), "worktree-"));
  const main = join(base, "main");
  mkdirSync(main);
  git(main, "init", "-q", "-b", "main");
  // 取り出すときに改行を変えない（Windows の git は既定で CRLF にする）
  git(main, "config", "core.autocrlf", "false");
  const config: unknown = JSON.parse(readFileSync(CONFIG, "utf8"));
  assert.ok(typeof config === "object" && config !== null && "commands" in config);
  const commands = config.commands;
  assert.ok(typeof commands === "object" && commands !== null);
  const install = `node -e "require('fs').writeFileSync('installed.txt', 'ok')"`;
  writeFileSync(join(main, "kit.config.json"), JSON.stringify({ ...config, commands: { ...commands, install } }));
  writeFileSync(join(main, ".gitignore"), "local.json\nnot-here.json\ninstalled.txt\n");
  writeFileSync(join(main, ".worktreeinclude"), "local.json\nnot-here.json\ntracked.txt\n");
  writeFileSync(join(main, "tracked.txt"), "git が管理する中身\n");
  git(main, "add", ".");
  git(main, "commit", "-q", "-m", "init");
  writeFileSync(join(main, "local.json"), '{"local":true}\n');
  writeFileSync(join(main, "tracked.txt"), "まだコミットしていない元の作業ツリーの変更\n");
  const worktree = join(base, "wt");
  git(main, "worktree", "add", "-q", "-b", "worktree-tmp", worktree);
  return { main, worktree, cleanup: () => rmSync(base, { recursive: true, force: true }) };
}

test("worktree の準備: 挙げたファイルが写り、元に無いファイルは飛ばし、git が管理しているファイルは上書きせず、依存を入れる", (t) => {
  const { worktree, cleanup } = repoWithWorktree();
  t.after(cleanup);
  const r = spawnSync("node", [SETUP], { cwd: worktree, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(readFileSync(join(worktree, "local.json"), "utf8"), '{"local":true}\n');
  assert.ok(!existsSync(join(worktree, "not-here.json")));
  assert.equal(readFileSync(join(worktree, "tracked.txt"), "utf8"), "git が管理する中身\n");
  assert.equal(readFileSync(join(worktree, "installed.txt"), "utf8"), "ok");
});

test("ブランチを作る: worktree の、まだコミットの無い作業用のブランチは、名前を変えて使う（使わないブランチを残さない）", (t) => {
  const { main, worktree, cleanup } = repoWithWorktree();
  t.after(cleanup);
  git(main, "remote", "add", "origin", main);
  git(main, "fetch", "-q", "origin");
  const r = spawnSync("node", [START, "chore/1-sample"], { cwd: worktree, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(git(worktree, "branch", "--show-current").trim(), "chore/1-sample");
  assert.equal(git(worktree, "rev-parse", "HEAD").trim(), git(main, "rev-parse", "origin/main").trim());
  assert.ok(!git(main, "branch", "--list", "worktree-tmp").trim(), "作業用のブランチは残らない");
});

test("ブランチを作る: 元の作業ツリーでは origin/main から作る。コミットのある worktree のブランチは変えずに止まる", (t) => {
  const { main, worktree, cleanup } = repoWithWorktree();
  t.after(cleanup);
  git(main, "remote", "add", "origin", main);
  git(main, "fetch", "-q", "origin");
  git(main, "checkout", "-q", "--", "tracked.txt");
  const inMain = spawnSync("node", [START, "chore/2-main"], { cwd: main, encoding: "utf8" });
  assert.equal(inMain.status, 0, inMain.stderr);
  assert.equal(git(main, "branch", "--show-current").trim(), "chore/2-main");
  writeFileSync(join(worktree, "work.txt"), "作業\n");
  git(worktree, "add", ".");
  git(worktree, "commit", "-q", "-m", "work");
  const busy = spawnSync("node", [START, "chore/3-busy"], { cwd: worktree, encoding: "utf8" });
  assert.equal(busy.status, 1);
  assert.match(busy.stderr, /コミットがあります/);
  assert.equal(git(worktree, "branch", "--show-current").trim(), "worktree-tmp");
});

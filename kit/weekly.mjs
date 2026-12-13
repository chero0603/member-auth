// 週 1 回の定期の起動の入口（OS の定期実行から動かす。docs/dev-process.md「週 1 回の定期の起動」）。判定と指示の文は kit/weekly.ts。
// 使い方: node kit/weekly.mjs           … kit/attention.mjs が 0 のときだけ、origin/main の新しい worktree で Claude Code を
//                                         頭のない形（claude -p）で起動し、指示の文を渡す。何も無ければ起動せずに 0 で終わる
//         node kit/weekly.mjs --prompt  … 指示の文を出す（Orca の automation の --prompt に渡す）
// 新しい worktree で動かすのは、/pr-merge がブランチを切り替えるので、人が使っている作業ツリーに触れないため。終わったら消す
import { spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WEEKLY_PROMPT, weeklyStep } from "./weekly.ts";

const isWin = process.platform === "win32";
// 見ている人がいないので、許可の確認には auto mode の判定で答える（docs/dev-process.md「週 1 回の定期の起動」）
const PERMISSION_MODE = "auto";
const stop = (message, code = 1) => {
  console.error(message);
  process.exit(code);
};

if (process.argv[2] === "--prompt") {
  console.log(WEEKLY_PROMPT);
  process.exit(0);
}

const top = spawnSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" });
if (top.status !== 0) stop("git の作業ツリーの中で実行してください。");
const root = top.stdout.trim();
const git = (...args) => spawnSync("git", args, { cwd: root, stdio: "inherit" }).status === 0;

const attention = spawnSync(process.execPath, [join(root, "kit", "attention.mjs")], { cwd: root, stdio: "inherit" });
const step = weeklyStep(attention.status);
if (step === "skip") {
  console.log("処理するものが無いので、Claude Code を起動せずに終わります。");
  process.exit(0);
}
if (step === "stop") stop("処理するものがあるかを調べられませんでした。Claude Code を起動せずに終わります。", 2);

if (!git("fetch", "-q", "origin", "main")) stop("origin の main を取得できませんでした。");
const dir = mkdtempSync(join(tmpdir(), "kit-weekly-"));
if (!git("worktree", "add", "-q", "--detach", dir, "origin/main")) stop(`worktree を作れませんでした（${dir}）。`);
let code = 1;
try {
  // Claude Code の起動の前に準備する（.worktreeinclude の手元の設定は、起動したときに読まれるため）
  const setup = spawnSync(process.execPath, [join(dir, "kit", "worktree-setup.mjs")], { cwd: dir, stdio: "inherit" });
  if (setup.status !== 0) throw new Error("worktree の準備（node kit/worktree-setup.mjs）が失敗しました。");
  console.log(`Claude Code を起動します（${dir}）。`);
  // 指示の文は標準入力で渡す（Windows の claude.cmd はシェルを通すので、引数は固定の文字列だけにする）
  const claude = spawnSync("claude", ["-p", "--permission-mode", PERMISSION_MODE], {
    cwd: dir,
    input: WEEKLY_PROMPT,
    stdio: ["pipe", "inherit", "inherit"],
    shell: isWin,
  });
  if (claude.error) throw new Error(`Claude Code を起動できませんでした（${claude.error.message}）。`);
  code = claude.status ?? 1;
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
} finally {
  if (!git("worktree", "remove", "--force", dir)) console.error(`worktree を消せませんでした（${dir}）。`);
}
process.exit(code);

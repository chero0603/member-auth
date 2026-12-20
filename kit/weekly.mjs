// 週 1 回の定期の起動の入口（OS の定期実行か Orca の automation から動かす。docs/upkeep.md「週 1 回の定期の起動」）。
// 判定と指示の文は kit/weekly.ts。
// 使い方: node kit/weekly.mjs … kit/attention.mjs が 0 のときだけ、origin/<既定> の新しい worktree で Claude Code を頭のない形
//         （claude -p）で起動し、指示の文を渡す。何も無ければ起動せずに 0、調べられなければ起動せずに 2 で終わる
// 新しい worktree で動かすのは、/pr-merge がブランチを切り替えるので、人が使っている作業ツリーに触れないため。終わったら消す。
// Claude Code の出力は、画面に出さずにログのファイル（git の共通のディレクトリの kit-weekly/）に書き、終了コードとその場所だけを出す。
// 出力は外の人が書いた PR の本文やリリースノートを引用しうるので、これを動かした側（Orca のすべてを許した Claude Code）に渡さないため
import { defaultBranch } from "./default-branch.mjs";
import { spawnSync } from "node:child_process";
import { closeSync, mkdirSync, mkdtempSync, openSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WEEKLY_PROMPT, weeklyStep } from "./weekly.ts";

const isWin = process.platform === "win32";
// 見ている人がいないので、許可の確認には auto mode の判定で答える（2026-12-13 の人の決定。Dependabot の PR の本文や
// リリースノートは外の人が書いたものなので、すべてを許した Claude Code には読ませない。docs/upkeep.md「週 1 回の定期の起動」）
const PERMISSION_MODE = "auto";
const stop = (message, code = 1) => {
  console.error(message);
  process.exit(code);
};

const top = spawnSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" });
if (top.status !== 0) stop("git の作業ツリーの中で実行してください。");
const root = top.stdout.trim();
const git = (...args) => spawnSync("git", args, { cwd: root, stdio: "inherit" }).status === 0;
// ログの置き場所。worktree を消しても残り、git の管理の外にある（元の作業ツリーと worktree で同じ場所）
const common = spawnSync("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], {
  cwd: root,
  encoding: "utf8",
});
if (common.status !== 0) stop("git の共通のディレクトリを読めませんでした。");
const logDir = join(common.stdout.trim(), "kit-weekly");

const attention = spawnSync(process.execPath, [join(root, "kit", "attention.mjs")], { cwd: root, stdio: "inherit" });
const step = weeklyStep(attention.status);
if (step === "skip") {
  console.log("処理するものが無いので、Claude Code を起動せずに終わります。");
  process.exit(0);
}
if (step === "stop") stop("処理するものがあるかを調べられませんでした。Claude Code を起動せずに終わります。", 2);

const primary = defaultBranch();
if (!git("fetch", "-q", "origin", primary)) stop(`origin の ${primary} を取得できませんでした。`);
const dir = mkdtempSync(join(tmpdir(), "kit-weekly-"));
if (!git("worktree", "add", "-q", "--detach", dir, `origin/${primary}`))
  stop(`worktree を作れませんでした（${dir}）。`);
let code = 1;
try {
  // Claude Code の起動の前に準備する（.worktreeinclude の手元の設定は、起動したときに読まれるため）
  const setup = spawnSync(process.execPath, [join(dir, "kit", "worktree-setup.mjs")], { cwd: dir, stdio: "inherit" });
  if (setup.status !== 0) throw new Error("worktree の準備（node kit/worktree-setup.mjs）が失敗しました。");
  mkdirSync(logDir, { recursive: true });
  const log = join(logDir, `${new Date().toISOString().replace(/[:.]/g, "-")}.log`);
  console.log(`Claude Code を起動します（${dir}）。出力は ${log} に書きます。`);
  const out = openSync(log, "w");
  // 指示の文は標準入力で渡す（Windows の claude.cmd はシェルを通すので、引数は固定の文字列だけにする）
  const claude = spawnSync("claude", ["-p", "--permission-mode", PERMISSION_MODE], {
    cwd: dir,
    input: WEEKLY_PROMPT,
    stdio: ["pipe", out, out],
    shell: isWin,
  });
  closeSync(out);
  if (claude.error) throw new Error(`Claude Code を起動できませんでした（${claude.error.message}）。`);
  code = claude.status ?? 1;
  console.log(`Claude Code は終了コード ${code} で終わりました。出力は ${log} にあります。`);
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
} finally {
  if (!git("worktree", "remove", "--force", dir)) console.error(`worktree を消せませんでした（${dir}）。`);
}
process.exit(code);

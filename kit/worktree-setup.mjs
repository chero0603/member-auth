// worktree の準備。使い方: worktree の中で node kit/worktree-setup.mjs
// 1. .worktreeinclude に挙げた git に入らないファイル（手元の設定など）を、元の作業ツリー（git worktree list の最初）から写す
//    （判定は kit/worktree.ts。秘密の値のファイル、git が管理しているファイル、すでにあるファイルは写さない）
// 2. 依存を入れる（kit.config.json の commands.install）
// git worktree add の後、Orca の worktree の準備、Claude Code の worktree のどれでも使える（Node と git だけで動く）
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { loadConfig } from "./load-config.mjs";
import { copyPlan, includeEntries } from "./worktree.ts";

const git = (...args) => spawnSync("git", args, { encoding: "utf8" });
const stop = (message) => {
  console.error(message);
  process.exit(1);
};

const top = git("rev-parse", "--show-toplevel");
if (top.status !== 0) stop("git の作業ツリーの中で実行してください。");
const root = top.stdout.trim();
// git worktree list の最初は、元の作業ツリー（ほかの worktree を作ったところ）
const source =
  git("worktree", "list", "--porcelain")
    .stdout.split("\n")[0]
    ?.replace(/^worktree /, "") ?? root;
const config = loadConfig(root);

if (source === root) {
  console.log("元の作業ツリーで実行したので、ファイルは写しません。");
} else {
  const include = join(root, ".worktreeinclude");
  const entries = existsSync(include) ? includeEntries(readFileSync(include, "utf8")) : [];
  const plan = copyPlan(entries, {
    tracked: (p) => git("ls-files", "--error-unmatch", "--", p).status === 0,
    inSource: (p) => existsSync(join(source, p)),
    inTarget: (p) => existsSync(join(root, p)),
  });
  for (const { path, copy, reason } of plan) {
    if (!copy) {
      console.log(`写さない: ${path}（${reason}）`);
      continue;
    }
    mkdirSync(dirname(join(root, path)), { recursive: true });
    copyFileSync(join(source, path), join(root, path));
    console.log(`写した: ${path}`);
  }
}

// commands.install はリポジトリに書いた値なのでシェルで実行する
if (spawnSync(config.commands.install, { cwd: root, stdio: "inherit", shell: true }).status !== 0) {
  stop(`依存を入れられませんでした（${config.commands.install}）。出力を確かめてください。`);
}

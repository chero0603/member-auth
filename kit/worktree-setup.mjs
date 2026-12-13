// worktree の準備。使い方: worktree の中で node kit/worktree-setup.mjs
// 1. .worktreeinclude に挙げた git に入らないファイル（手元の設定など）を、元の作業ツリー（git worktree list の最初）から写す
//    （判定は kit/worktree.ts。秘密の値のファイル、git が管理しているファイル、すでにあるファイルは写さない）
// 2. 依存を入れる（kit.config.json の commands.install）
// git worktree add の後、Orca の worktree の準備、Claude Code の worktree のどれでも使える（Node と git だけで動く）
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { loadConfig } from "./load-config.mjs";
import { copyPlan, includeEntries, mainWorktree } from "./worktree.ts";

const stop = (message) => {
  console.error(message);
  process.exit(1);
};

const top = spawnSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" });
if (top.status !== 0) stop("git の作業ツリーの中で実行してください。");
const root = top.stdout.trim();
// ここから先の git は作業ツリーの直下で動かす（サブディレクトリから実行しても、パスを同じに読む）
const git = (...args) => spawnSync("git", args, { cwd: root, encoding: "utf8" });
// git worktree list の最初は、元の作業ツリー（ほかの worktree を作ったところ）
const list = git("worktree", "list", "--porcelain");
const source = list.status === 0 ? mainWorktree(list.stdout) : null;
if (source === null) stop("git worktree list を読めませんでした。git の版と worktree の状態を確かめてください。");
const config = loadConfig(root);

/** 元の作業ツリーでの、そのパスの種類（リンクは先をたどる） */
const kindInSource = (p) => {
  try {
    const stat = statSync(join(source, p));
    if (stat.isFile()) return "file";
    if (stat.isDirectory()) return "directory";
  } catch {
    // 無い（途中がファイルのときも）
  }
  return "missing";
};

if (source === root) {
  console.log("元の作業ツリーで実行したので、ファイルは写しません。");
} else {
  const include = join(root, ".worktreeinclude");
  const entries = existsSync(include) ? includeEntries(readFileSync(include, "utf8")) : [];
  const plan = copyPlan(entries, {
    tracked: (p) => git("ls-files", "--error-unmatch", "--", p).status === 0,
    inSource: kindInSource,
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

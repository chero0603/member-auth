// worktree の準備。使い方: worktree の中で node kit/worktree-setup.mjs
// 1. .worktreeinclude に挙げた git に入らないファイル（手元の設定など）を、元の作業ツリー（git worktree list の最初）から写す
//    （判定は kit/worktree.ts。秘密の値のファイル、git が管理しているファイル、すでにあるファイルは写さない）
// 2. 依存を入れる（kit.config.json の commands.install）
// git worktree add の後、Orca の worktree の準備、Claude Code の worktree のどれでも使える（Node と git だけで動く）。
// 同じ worktree で同時に動いたとき（Orca の準備と、その中の作業者など）は、後の方が前の方の終わりを待つ（依存を入れる処理が
// ぶつかって node_modules が壊れないように）。後の方は、依存がもう入っていれば入れ直さない（kit/npm-install.mjs）
import { spawnSync } from "node:child_process";
import {
  closeSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  rmSync,
  statSync,
  writeSync,
} from "node:fs";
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

// ---------- 同時に動いたときの鍵（worktree ごとの git の管理場所に置くので、作業ツリーは汚れない） ----------

const LOCK = join(git("rev-parse", "--absolute-git-dir").stdout.trim(), "kit-worktree-setup.lock");
// 持ち主が落ちて残った鍵を外す役の鍵。外せるのを 1 つだけにする（2 つが同時に外すと、片方が新しく取った鍵まで消すため）
const TAKEOVER = `${LOCK}.takeover`;
const WAIT_LIMIT_MS = 15 * 60 * 1000;
// 外す役が落ちて残った TAKEOVER は、これより古ければ外す（外す役の仕事は一瞬で終わる）
const TAKEOVER_STALE_MS = 60 * 1000;
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
/** 鍵の中身（持ち主のプロセスの番号）。鍵が無ければ null */
const readHolder = () => {
  try {
    return readFileSync(LOCK, "utf8").trim();
  } catch {
    return null;
  }
};
/** 鍵の持ち主が動いているか（書きかけで中身がまだ無いときも、動いているとみなす） */
const alive = (holder) => {
  if (holder === "") return true;
  try {
    process.kill(Number(holder), 0);
    return true;
  } catch (e) {
    return e.code === "EPERM";
  }
};
/** 落ちた持ち主（holder）の鍵を外す。外す役の鍵を取れたときだけ、まだ同じ持ち主の鍵であることを確かめてから外す */
const removeStale = (holder) => {
  try {
    closeSync(openSync(TAKEOVER, "wx"));
  } catch {
    try {
      if (Date.now() - statSync(TAKEOVER).mtimeMs > TAKEOVER_STALE_MS) rmSync(TAKEOVER, { force: true });
    } catch {
      // 外す役が終わって、もう無い
    }
    return;
  }
  try {
    if (readHolder() === holder) rmSync(LOCK, { force: true });
  } finally {
    rmSync(TAKEOVER, { force: true });
  }
};
for (let waited = 0; ; waited += 1000) {
  try {
    const fd = openSync(LOCK, "wx");
    writeSync(fd, String(process.pid));
    closeSync(fd);
    break;
  } catch (e) {
    if (e.code !== "EEXIST") throw e;
  }
  const holder = readHolder();
  if (holder === null) continue;
  if (!alive(holder)) {
    removeStale(holder);
    sleep(50);
    continue;
  }
  if (waited === 0) console.log("この worktree で、ほかの準備（Orca の準備など）が動いています。終わるのを待ちます。");
  if (waited >= WAIT_LIMIT_MS) stop(`ほかの準備が 15 分たっても終わりません（${LOCK}）。`);
  sleep(1000);
}
// 終わったら、自分の鍵のときだけ外す（ほかのプロセスの鍵を消さない）
process.on("exit", () => {
  if (readHolder() === String(process.pid)) rmSync(LOCK, { force: true });
});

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

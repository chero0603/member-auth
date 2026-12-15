// 再現テストは元の作業ツリーを一時的に書き換える。変異の計測は独立したコピーで行う。
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MUTATION_MARKER } from "./mutation.ts";

const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trimEnd();
const dirtyFiles = () => git("status", "--porcelain");

/**
 * 作業ツリーのファイルを書き換えて元に戻す処理 work を行い、その結果を返す。始める前と終わった後に作業ツリーが clean で
 * なければ、理由を投げる。what は、知らせの文の「〜る前に」「〜たあと」の前の部分
 */
export function rewriting(what, work) {
  const before = dirtyFiles();
  if (before) {
    throw new Error(
      `${what}る前に、作業ツリーに未コミットの変更があります。前の実行が途中で切れたときは、書き換えたままの` +
        `ファイルが残っているので、git restore で戻してください。ほかの変更は、コミットするか片付けてから実行してください。\n${before}`,
    );
  }
  const marker = join(git("rev-parse", "--absolute-git-dir"), MUTATION_MARKER);
  writeFileSync(marker, String(process.pid));
  let result;
  try {
    result = work();
  } finally {
    rmSync(marker, { force: true });
  }
  const after = dirtyFiles();
  if (after) {
    throw new Error(
      `${what}たあと、作業ツリーが元に戻っていません。書き換えたままのファイルを git restore などで戻し、git status が空に` +
        `なってから実行し直してください（ほかの確かめと審査は、まだ始めない）。\n${after}`,
    );
  }
  return result;
}

/** ranges（「ファイル:始めの行-終わりの行」）に変異を当て、コマンドの標準出力を返す。当てられなければ理由を投げる */
export function runMutation({ command: line }, ranges, snapshot) {
  const [command = "", ...args] = line.split(/\s+/).filter(Boolean);
  if (dirtyFiles()) throw new Error("変異を当てる前に、作業ツリーに未コミットの変更があります。");
  const dir = mkdtempSync(join(tmpdir(), "kit-analysis-"));
  try {
    const head = snapshot ?? git("rev-parse", "HEAD");
    git("clone", "--quiet", "--no-hardlinks", "--no-checkout", process.cwd(), dir);
    git("-C", dir, "checkout", "--quiet", "--detach", head);
    // clone した origin は元の作業ツリーのパス（worktree なら .claude/worktrees/<名前>）になる。テストは origin の URL から
    // リポジトリの固有名を読むので、元のリポジトリの origin に戻す
    if (git("remote").split("\n").includes("origin"))
      git("-C", dir, "remote", "set-url", "origin", git("remote", "get-url", "origin"));
    const modules = join(process.cwd(), "node_modules");
    if (existsSync(modules)) symlinkSync(modules, join(dir, "node_modules"), "junction");
    const r = spawnSync(command, [...args, ...ranges], {
      cwd: dir,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
      stdio: ["ignore", "pipe", "inherit"],
    });
    if (r.status !== 0)
      throw new Error(`変異の計測が未完了です（${line}）
${r.stdout ?? ""}${r.error ?? r.signal ?? ""}`);
    if (!snapshot && (git("rev-parse", "HEAD") !== head || dirtyFiles()))
      throw new Error("計測中に作業ツリーが変わりました。結果は使えません。");
    return r.stdout;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

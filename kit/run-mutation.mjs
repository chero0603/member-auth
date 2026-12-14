// kit.config.json の mutation.command で変異を当て、生き残った変異（標準出力。1 行に 1 つ）を受け取る（kit/review-input.mjs は
// 変えた行に当てる。対象の全体に当てるときも使う）。コマンドは作業ツリーのファイルを書き換えることがあるので、前後で
// 作業ツリーが clean かを確かめ、当てているあいだは目印（kit/mutation.ts の MUTATION_MARKER）を置く
import { execFileSync, spawnSync } from "node:child_process";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { MUTATION_MARKER } from "./mutation.ts";

const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trimEnd();
const dirtyFiles = () => git("status", "--porcelain");

/** ranges（「ファイル:始めの行-終わりの行」）に変異を当て、コマンドの標準出力を返す。当てられなければ理由を投げる */
export function runMutation({ command: line }, ranges) {
  const before = dirtyFiles();
  if (before) {
    throw new Error(
      "変異を当てる前に、作業ツリーに未コミットの変更があります。前の実行が途中で切れたときは、変異を埋め込んだままの" +
        `ファイルが残っているので、git restore で戻してください。ほかの変更は、コミットするか片付けてから実行してください。\n${before}`,
    );
  }
  const [command = "", ...args] = line.split(/\s+/).filter(Boolean);
  const marker = join(git("rev-parse", "--absolute-git-dir"), MUTATION_MARKER);
  writeFileSync(marker, String(process.pid));
  const r = spawnSync(command, [...args, ...ranges], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    stdio: ["ignore", "pipe", "inherit"],
  });
  rmSync(marker, { force: true });
  const after = dirtyFiles();
  if (after) {
    throw new Error(
      `変異を当てたあと、作業ツリーが元に戻っていません。変異を埋め込んだままのファイルを git restore などで戻し、git status が空に` +
        `なってから実行し直してください（ほかの確かめと審査は、まだ始めない）。\n${after}`,
    );
  }
  if (r.status !== 0) {
    throw new Error(
      `変異を当てるコマンド（${line}）が失敗しました。出力を確かめてください。\n${r.stdout ?? ""}${r.error ?? ""}`,
    );
  }
  return r.stdout;
}

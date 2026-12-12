// 当て済みのマイグレーション（origin/main にある migrations/*.sql）の変更・削除・名前の変更を止める（npm run check の一部）。
// wrangler d1 migrations apply は当て済みのファイルを当て直さないので、書き換えると本番と構造がずれる。直すときは新しいファイルを足す。
// 比べるのは origin/main との分かれ目と、今の作業ツリー（コミット前の変更も含む）。新しいファイルを足すのは止めない
import { spawnSync } from "node:child_process";

const git = (...args) => spawnSync("git", args, { encoding: "utf8" });

const base = git("merge-base", "HEAD", "origin/main");
if (base.status !== 0) {
  console.error("origin/main と比べられません。git fetch origin してから、もう一度実行してください。");
  process.exit(1);
}
const diff = git("diff", "--name-status", "--diff-filter=DMRT", base.stdout.trim(), "--", "migrations/");
if (diff.status !== 0) {
  console.error(diff.stderr);
  process.exit(1);
}
const changed = diff.stdout.trim();
if (changed) {
  console.error(
    "当て済みのマイグレーションを変えています。本番には当て直されないので、元に戻し、直す内容は新しいマイグレーションのファイルに書いてください。\n",
  );
  for (const line of changed.split("\n")) console.error(`  ${line}`);
  process.exit(1);
}

// PR の差分の指紋。審査の合格の記録（scripts/review-record.mjs）と、マージの関門（.claude/hooks/merge-gate.mjs）が使う。
// 変えたファイルごとの、変更前後の blob の SHA とモード（git diff --raw）から作る。blob の SHA は中身そのものから
// 決まるので、空白だけ・バイナリの中身・モードの変更も指紋に表れる（git patch-id は空白を取り除くので使わない）。
// main を取り込んでも、PR が変えていないファイルは差分に出ないので、PR の差分が同じなら指紋は同じ
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";

/** base と head の分かれ目から head までの差分（git diff base...head）の指紋。差分が無いか、読めなければ null */
export function diffFingerprint(base, head, cwd = process.cwd()) {
  // 手元の git の設定（名前の変更の見つけ方、SHA の省き方）で形が変わらないようにする
  const raw = spawnSync("git", ["diff", "--raw", "--no-abbrev", "--no-renames", `${base}...${head}`], {
    cwd,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  if (raw.status !== 0 || !raw.stdout.trim()) return null;
  return createHash("sha256").update(raw.stdout).digest("hex");
}

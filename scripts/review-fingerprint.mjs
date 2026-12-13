// PR の差分の指紋（git patch-id --stable）。審査の合格の記録（scripts/review-record.mjs）と、マージの関門
// （.claude/hooks/merge-gate.mjs）が使う。審査したのは PR の差分なので、main を取り込んでも PR の差分が同じなら指紋は同じ
import { spawnSync } from "node:child_process";
import { fingerprintOf } from "../src/verify-gate.ts";

/** base と head の分かれ目から head までの差分（git diff base...head）の指紋。差分が無いか、読めなければ null */
export function diffFingerprint(base, head, cwd = process.cwd()) {
  // 手元の git の設定（外部の diff、色）で差分の形が変わらないようにする
  const diff = spawnSync("git", ["diff", "--no-ext-diff", "--no-color", `${base}...${head}`], {
    cwd,
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
  });
  if (diff.status !== 0) return null;
  const id = spawnSync("git", ["patch-id", "--stable"], { cwd, input: diff.stdout, encoding: "utf8" });
  return id.status === 0 ? fingerprintOf(id.stdout) : null;
}

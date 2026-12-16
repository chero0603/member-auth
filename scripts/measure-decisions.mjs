// Stryker の inPlace が作業ツリーを変更しないよう、一時コピーで実行する。
import { cpSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { loadAllowed } from "../kit/load-config.mjs";
import { checkSurvivors } from "../kit/mutation.ts";
import { suites } from "./decision-runner.mjs";

console.time("判定の変異計測");
const dir = mkdtempSync(join(tmpdir(), "decisions-"));
try {
  for (const file of ["src", "kit", "test", "scripts", "package.json", "package-lock.json"]) {
    cpSync(file, join(dir, file), { recursive: true });
  }
  symlinkSync(resolve("node_modules"), join(dir, "node_modules"), "junction");
  const result = spawnSync(
    process.execPath,
    ["kit/node/mutate.mjs", "--plugin", join(dir, "scripts/decision-runner.mjs"), ...Object.keys(suites)],
    { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] },
  );
  if (result.status !== 0)
    throw new Error(`計測未完了 ${result.error ?? result.signal ?? result.status}\n${result.stdout}`);
  // 引数に現行の runMutation の出力を渡すと、同じソースに当てた結果を両方向に照合する。
  const baseline = process.argv[2];
  if (baseline) {
    const lines = (text) =>
      text
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean);
    const previous = lines(readFileSync(baseline, "utf8"));
    for (const line of lines(result.stdout)) {
      const index = previous.indexOf(line);
      if (index < 0) {
        console.error("今回だけ未検出", line);
        process.exitCode = 1;
      } else previous.splice(index, 1);
    }
    for (const line of previous) console.log("現行だけ未検出", line);
    if (!previous.length && !process.exitCode) console.log("現行との検出差 0 件");
  }
  const allowed = loadAllowed().filter(({ file }) => Object.hasOwn(suites, file));
  const { kept, left, stale } = checkSurvivors(result.stdout, allowed, (file) => readFileSync(join(dir, file), "utf8"));
  for (const { file, code, change } of stale) console.log("今回の未検出にない許容記録", file, code, change);
  console.log(`許容済み ${kept} 件、未記録 ${left.length} 件`);
  if (left.length) {
    console.error(left);
    process.exitCode = 1;
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
  console.timeEnd("判定の変異計測");
}

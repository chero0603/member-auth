// 変異の計測。既定は --diff（既定ブランチとの分岐点から変えた行）。--all は対象の全体で、どの生き残りにも当たらない古い記録も知らせる
import { defaultBranch } from "./default-branch.mjs";
import { execFileSync } from "node:child_process";
import { loadAllowed, loadConfig } from "./load-config.mjs";
import {
  ALLOWED_FILE,
  allowedTemplate,
  checkSurvivors,
  mutationRanges,
  survivorsMessage,
  wholeRanges,
} from "./mutation.ts";
import { runMutation } from "./run-mutation.mjs";

const git = (...args) => execFileSync("git", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
// 計測を始めたあとで開発を続けても、記録の照合には計測したコミットを使う。
const head = git("rev-parse", "HEAD").trim();
const sources = new Map();
const read = (file) => {
  if (!sources.has(file)) sources.set(file, git("show", `${head}:${file}`));
  return sources.get(file);
};
/** どの生き残りにも当たらなかった記録を知らせる（全体に当てたときだけ意味がある） */
const reportStale = (stale) => {
  for (const { file, code, change } of stale)
    console.log(`もう当たらない記録（${ALLOWED_FILE} から消す）: ${file} の「${code}」の ${change}`);
};
const { mutation } = loadConfig();
if (!mutation) throw new Error("kit.config.json に mutation がありません");
const [mode = "--diff", ...rest] = process.argv.slice(2);
if (rest.length || !["--diff", "--all"].includes(mode)) throw new Error("node kit/analyze-mutation.mjs [--diff|--all]");
if (git("status", "--porcelain"))
  throw new Error("未コミットの変更があります。変異の計測はコミット後に実行してください。");
const allowed = loadAllowed();
const ranges =
  mode === "--all"
    ? wholeRanges(git("ls-tree", "-r", "--name-only", "-z", head).split("\0").filter(Boolean), mutation, read)
    : mutationRanges(
        git(
          "-c",
          "core.quotePath=false",
          "diff",
          "--unified=0",
          "--no-prefix",
          "--no-color",
          "--no-ext-diff",
          "--no-renames",
          `origin/${defaultBranch()}...${head}`,
          "--",
        ),
        mutation,
      );
if (!ranges.length) {
  console.log("変異の対象となる変更はありません");
  if (mode === "--all") reportStale(allowed);
} else {
  console.log(head, "計測対象（完了の表示がない場合は全範囲が未確定）", ranges.join(" "));
  const started = performance.now();
  const { left, kept, stale } = checkSurvivors(runMutation(mutation, ranges, head), allowed, read);
  console.log(
    `計測完了（${Math.round((performance.now() - started) / 1000)} 秒）。理由を記録して残したもの ${kept} 件`,
  );
  if (mode === "--all") reportStale(stale);
  if (left.length) {
    console.error(survivorsMessage(left), allowedTemplate(left, read));
    process.exitCode = 1;
  }
}

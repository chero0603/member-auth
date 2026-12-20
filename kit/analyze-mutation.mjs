// 通常は 既定ブランチ との分岐点から。週次は前回成功した計測のコミットから（無ければ実行の遅れを考慮して 8 日分）、全体は手動のみ。
import { defaultBranch } from "./default-branch.mjs";
import { execFileSync } from "node:child_process";
import { loadAllowed, loadConfig } from "./load-config.mjs";
import { allowedTemplate, checkSurvivors, mutationRanges, survivorsMessage, wholeRanges } from "./mutation.ts";
import { runMutation } from "./run-mutation.mjs";

const git = (...args) => execFileSync("git", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
// 計測を始めたあとで開発を続けても、記録の照合には計測したコミットを使う。
const head = git("rev-parse", "HEAD").trim();
const sources = new Map();
const read = (file) => {
  if (!sources.has(file)) sources.set(file, git("show", `${head}:${file}`));
  return sources.get(file);
};
const { mutation } = loadConfig();
if (!mutation) throw new Error("kit.config.json に mutation がありません");
const [given = "--diff", ...rest] = process.argv.slice(2);
// --since <SHA>: 前回成功した週次の計測のコミットから後（失敗・中断した週の変更も測る）。履歴に無ければ 8 日分
const since = given === "--since" ? rest.shift() : undefined;
if (
  rest.length ||
  !["--diff", "--recent", "--all", "--since"].includes(given) ||
  (since && !/^[0-9a-f]{40}$/.test(since))
)
  throw new Error("node kit/analyze-mutation.mjs [--diff|--recent|--all|--since <40 文字の SHA>]");
const known = (sha) => {
  try {
    git("merge-base", "--is-ancestor", sha, head);
    return true;
  } catch {
    return false;
  }
};
const lost = since !== undefined && !known(since);
if (lost) console.log(`${since} は履歴に無いので、8 日分を測ります`);
const mode = lost ? "--recent" : given;
if (git("status", "--porcelain"))
  throw new Error("未コミットの変更があります。変異の計測はコミット後に実行してください。");
const allowed = loadAllowed();
const base =
  mode === "--since"
    ? since
    : mode === "--recent"
      ? git("rev-list", "--first-parent", "-1", "--before=8 days ago", head).trim() ||
        git("rev-list", "--first-parent", "--max-parents=0", head).trim()
      : mode === "--all"
        ? null
        : `origin/${defaultBranch()}...${head}`;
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
          ...(mode === "--diff" ? [base] : [base, head]),
          "--",
        ),
        mutation,
      );
if (!ranges.length) {
  console.log("変異の対象となる変更はありません");
} else {
  console.log(head, "計測対象（完了の表示がない場合は全範囲が未確定）", ranges.join(" "));
  const started = performance.now();
  const { left, kept } = checkSurvivors(runMutation(mutation, ranges, head), allowed, read);
  console.log(
    `計測完了（${Math.round((performance.now() - started) / 1000)} 秒）。理由を記録して残したもの ${kept} 件`,
  );
  if (left.length) {
    console.error(survivorsMessage(left), allowedTemplate(left, read));
    process.exitCode = 1;
  }
}

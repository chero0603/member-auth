// 開発環境の直近 30 日の数字を、GitHub とリポジトリから毎回計算して出す（/process-review が読む）。何も保存しない。
// 使い方: node kit/metrics.mjs [--mutation]
// --mutation を付けると、kit.config.json の mutation の対象の全体に変異を当て、生き残りの数も出す。1 時間以上かかることがあり、
// 一時コピーで実行し、計測中に元の作業ツリーが変わると結果は使わない。未コミットの変更があれば、何も数えずに止まる
// （kit/run-mutation.mjs）。理由を記録していない生き残りがあれば、人に聞かずに Issue を作って Backlog に置く（同じ題名の開いている
// Issue があれば、コメントで足す）。動かすときの目安は docs/upkeep.md
// 計算（中央値・割合・2 回目の審査の判定・permissions とフックの数え方・CI の工程ごとの所要時間）は kit/metrics.ts、文書の一覧は kit/docs.mjs
import { defaultBranch } from "./default-branch.mjs";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { agentDocs, charCount, sharedDocs } from "./docs.mjs";
import { loadAllowed, loadConfig } from "./load-config.mjs";
import { ciStepLines, fileSurvivors, median, mutationLines, ratio, secondReview, settingsCounts } from "./metrics.ts";
import { runMutation } from "./run-mutation.mjs";

const DAYS = 30;
const DAY = 24 * 60 * 60 * 1000;
// 既定ブランチの CI のワークフロー（/issue-run が着手の前に確かめるものと同じ）
const primary = defaultBranch();
const CI_WORKFLOW = "ci";
// その中の、検査を行うジョブ（.github/workflows/ci.yml）と、通常の検査の所要時間の目標（#220）。工程ごとの時間は直近の成功の
// 実行から数える（1 回ごとに gh を呼ぶので、数を限る）
const CI_JOB = "ci";
const CHECK_TARGET = 2 * 60 * 1000;
const STEP_RUNS = 10;

const config = loadConfig();
const now = Date.now();
const since = now - DAYS * DAY;
const day = (ms) => new Date(ms).toISOString().slice(0, 10);
const gh = (args) => JSON.parse(execFileSync("gh", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }));
const number = (n) => n.toLocaleString("en-US");
const percent = (r) => (r === null ? "—" : `${Math.round(r * 100)}%`);
const duration = (ms) => {
  if (ms === null) return "—";
  const minutes = ms / 60000;
  if (minutes < 60) return `${Math.round(minutes)} 分`;
  return minutes < 48 * 60 ? `${(minutes / 60).toFixed(1)} 時間` : `${(minutes / 60 / 24).toFixed(1)} 日`;
};

// ---------- 変異（--mutation のときだけ。作業ツリーが clean でなければ止まるので、ほかの数字より先に行う） ----------

const tracked = execFileSync("git", ["ls-files", "-z"], { encoding: "utf8" }).split("\0").filter(Boolean);
const read = (file) => readFileSync(file, "utf8");
const { lines: mutants, left } = mutationLines(
  process.argv.slice(2),
  config.mutation,
  loadAllowed(),
  tracked,
  read,
  runMutation,
  () => performance.now() / 1000,
);

// ---------- 見逃しの起票（計測の直後に行う。後の GitHub の数字が取れなくても、起票と見逃しの一覧は残る） ----------

try {
  const filed = fileSurvivors(left, (command, args, input) => execFileSync(command, args, { encoding: "utf8", input }));
  if (filed) console.log(filed);
} catch (e) {
  console.error(
    `見逃しの起票を終えられませんでした: ${e.message}\n同じ題名の開いている Issue が無ければ、次の一覧で起票する:\n${left.join("\n")}`,
  );
  process.exitCode = 1;
}

// ---------- GitHub ----------

// 検索は日付の単位なので、30 日の境目は時刻で絞り直す
const merged = gh([
  "pr",
  "list",
  "--state",
  "merged",
  "--search",
  `merged:>=${day(since)}`,
  "--limit",
  "1000",
  "--json",
  "number,createdAt,mergedAt,comments",
]).filter((pr) => Date.parse(pr.mergedAt) >= since);
const toMerge = median(merged.map((pr) => Date.parse(pr.mergedAt) - Date.parse(pr.createdAt)));
const reviewedTwice = merged.filter((pr) => secondReview(pr.comments.map((c) => c.body))).length;

const runs = gh([
  "run",
  "list",
  "--workflow",
  CI_WORKFLOW,
  "--branch",
  primary,
  "--created",
  `>=${day(since)}`,
  "--limit",
  "1000",
  "--json",
  "databaseId,conclusion,createdAt",
]).filter((run) => Date.parse(run.createdAt) >= since);
const failures = runs.filter((run) => run.conclusion === "failure").length;
const stepRuns = runs
  .filter((run) => run.conclusion === "success")
  .toSorted((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
  .slice(0, STEP_RUNS)
  .map((run) => gh(["run", "view", String(run.databaseId), "--json", "jobs"]).jobs);

const dependabot = gh(["pr", "list", "--state", "open", "--author", "app/dependabot", "--json", "number,createdAt"]);
const oldest = dependabot.toSorted((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt))[0];

// ---------- リポジトリ ----------

const sum = (files) => files.reduce((total, file) => total + charCount(file), 0);
const agents = agentDocs();
const shared = sharedDocs(config.docs.shared);

const SETTINGS = ".claude/settings.json";
const settings = settingsCounts(existsSync(SETTINGS) ? JSON.parse(readFileSync(SETTINGS, "utf8")) : {});
// git のフックの置き場所（core.hooksPath を設定していればそこ）。*.sample は git が置く見本なので数えない
const hooksDir = execFileSync("git", ["rev-parse", "--git-path", "hooks"], { encoding: "utf8" }).trim();
const gitHooks = existsSync(hooksDir)
  ? readdirSync(hooksDir, { withFileTypes: true }).filter((e) => e.isFile() && !e.name.endsWith(".sample")).length
  : 0;

// 検査はリポジトリに書いた値なのでシェルで実行する。出力は数字に要らないので捨てる
const started = performance.now();
const check = spawnSync(config.commands.check, { shell: true, stdio: "ignore" });
const seconds = ((performance.now() - started) / 1000).toFixed(1);
const checkResult = check.status === 0 ? "通った" : `失敗した。終了コード ${check.status ?? check.signal}`;

// ---------- 出力 ----------

const { allow, ask, deny, hooks } = settings;
console.log(
  [
    `直近 ${DAYS} 日（${day(since)} から ${day(now)} まで）の開発環境の数字`,
    "",
    `- マージした PR: ${merged.length}`,
    `- PR の作成からマージまでの時間（中央値）: ${duration(toMerge)}`,
    `- 2 回目の審査に入った PR: ${reviewedTwice} / ${merged.length}（${percent(ratio(reviewedTwice, merged.length))}）`,
    `- ${primary} の CI（${CI_WORKFLOW}）の失敗: ${failures} / ${runs.length} 回`,
    ...ciStepLines(stepRuns, CI_JOB, CHECK_TARGET),
    `- 開いている Dependabot の PR の最も古いもの: ${oldest ? `${Math.floor((now - Date.parse(oldest.createdAt)) / DAY)} 日（#${oldest.number}）` : "なし"}`,
    `- AI エージェント向けの文書: ${number(sum(agents))} 字（${agents.length} ファイル）`,
    `- 人と Claude Code の両方が読む文書（${config.docs.shared.join("・")}）: ${number(sum(shared))} 字（${shared.length} ファイル）`,
    `- permissions の規則: ${allow + ask + deny}（allow ${allow}・ask ${ask}・deny ${deny}）`,
    `- フック: Claude Code ${hooks}・git ${gitHooks}`,
    `- 検査（${config.commands.check}）の所要時間: ${seconds} 秒（${checkResult}）`,
    ...mutants,
  ].join("\n"),
);

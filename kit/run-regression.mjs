// バグ修正の PR の再現テストを、修正前のコードで流す（kit/review-input.mjs が使う。判定は kit/regression.ts）。
// 依存を入れ直さずに済むよう、作業ツリーのテスト以外のファイルを、その場で 既定ブランチ と分かれたところの中身にし、終わったら戻す
import { localBranch } from "./default-branch.mjs";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, rmSync } from "node:fs";
import { regressionBlocker, regressionPlan } from "./regression.ts";
import { rewriting } from "./run-mutation.mjs";

const git = (...args) => execFileSync("git", args, { encoding: "utf8" });
const list = (text) => text.split("\0").filter(Boolean);

/** files を commit の中身にする（commit に無いファイルは消す） */
function checkout(commit, files) {
  if (!files.length) return;
  const there = list(git("ls-tree", "-r", "-z", "--name-only", commit, "--", ...files));
  if (there.length) git("restore", `--source=${commit}`, "--worktree", "--", ...there);
  for (const file of files) if (!there.includes(file)) rmSync(file, { force: true });
}

/**
 * 修正前のコードで再現テストを流した出力。行わないときは null。落ちるテストが無ければ、理由を投げる。
 * tests は kit.config.json の regressionTests
 */
export function runRegression(branch, tests, primary = localBranch()) {
  const changed = list(git("diff", "-z", "--name-only", "--no-renames", `origin/${primary}...HEAD`));
  const plan = regressionPlan(branch, tests, changed, existsSync);
  if (plan === null) return null;
  if (typeof plan === "string") throw new Error(plan);
  const base = git("merge-base", `origin/${primary}`, "HEAD").trim();
  const targets = new Set(plan.runs.flatMap((run) => run.files));
  const compare =
    changed.every((file) => targets.has(file)) &&
    git("diff", "--name-only", "--no-renames", "--diff-filter=m", base, "HEAD") === "";
  const restore = compare ? changed : plan.before;
  const results = rewriting("再現テストを修正前のコードで確かめ", () => {
    try {
      checkout(base, restore);
      return execute(plan.runs, "修正前");
    } finally {
      checkout("HEAD", restore);
    }
  });
  const after = compare ? execute(plan.runs, "修正後") : [];
  const text = [...results, ...after].map((r) => r.text).join("\n");
  const blocker = regressionBlocker(results.map((r) => r.status));
  if (blocker) throw new Error(`${blocker}。\n${text}`);
  if (after.some((r) => r.status !== 0)) throw new Error(`修正後のテストが失敗しました。\n${text}`);
  return text;
}

function execute(runs, phase) {
  return runs.map(({ command: line, files }) => {
    const [command = "", ...args] = line.split(/\s+/).filter(Boolean);
    const r = spawnSync(command, [...args, ...files], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
    // コマンドを始められないことと、合図で止められたことを、テストが落ちたと取り違えない
    if (r.status === null) {
      throw new Error(`再現テストのコマンド（${line}）が終わりませんでした（${r.error?.message ?? r.signal}）`);
    }
    const title = `$ ${line} ${files.join(" ")}（${phase}のコード。終了コード ${r.status}）`;
    return { status: r.status, text: `${title}\n${r.stdout}${r.stderr}` };
  });
}

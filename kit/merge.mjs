// AI と人の共通入口。合格を確認した SHA だけをマージする。--audit は main への push 後の読み取り専用検査。
import { execFileSync } from "node:child_process";
import { agentReviewBlocker, closesBlocker, decisionsBlocker, localTestBlocker } from "./gate.ts";
import { repoName } from "./load-config.mjs";
import { diffFingerprint } from "./review-fingerprint.mjs";

const run = (cmd, ...args) => execFileSync(cmd, args, { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 }).trim();
const git = (...args) => run("git", ...args);
const shaPattern = /^[a-f0-9]{40}$/;
function check(ok, reason) {
  if (!ok) throw new Error(reason);
}

function evidence(repo, number, head, branch, base, tree) {
  const api = (path) => JSON.parse(run("gh", "api", `repos/${repo}/${path}`));
  const { statuses } = api(`commits/${head}/status`);
  const status = (name) => statuses.find((s) => s.context === name);
  const local = localTestBlocker(status("local-test"), base);
  check(!local, local);
  const review = agentReviewBlocker(status("agent-review"), diffFingerprint(base, tree));
  check(!review, review);

  // 別のワークフローや手動実行、以前の成功、ジョブのスキップを合格として扱わない。
  // run の pull_requests はマージ後に空になるので見ない。ci.yml の pull_request は main 向けの PR だけで動くため、
  // event と、PR のブランチ（同じ SHA の別の PR と分ける）と最新コミット（head）で、この PR の CI と分かる（#223）
  const query = `event=pull_request&branch=${encodeURIComponent(branch)}&head_sha=${head}&per_page=1`;
  const [latest] = api(`actions/workflows/ci.yml/runs?${query}`).workflow_runs;
  const success = (item) => item?.status === "completed" && item.conclusion === "success";
  check(
    success(latest) && latest.head_sha === head && latest.head_branch === branch && latest.event === "pull_request",
    `#${number} の最新コミットの PR CI が未確認です。実行状況と対象 SHA を確認してください。`,
  );
  // 失敗ジョブだけを再実行すると、成功済みの別ジョブは最新回に含まれない。
  // 同じ run 内で各ジョブの最後の実行だけを採用する。失敗やスキップを古い成功で置き換えない。
  const results = new Map();
  for (let attempt = latest.run_attempt; attempt >= 1; attempt--) {
    const { jobs, total_count } = api(`actions/runs/${latest.id}/attempts/${attempt}/jobs`);
    check(
      Array.isArray(jobs) && (total_count === undefined || total_count === jobs.length),
      "CI のジョブ一覧が不完全です。",
    );
    for (const job of jobs) {
      if (!results.has(job.name)) results.set(job.name, job);
    }
    if (results.has("ci") && results.has("decisions")) break;
  }
  const passed = (jobName, steps) => {
    const job = results.get(jobName);
    return success(job) && steps.every((name) => job.steps.some((step) => step.name === name && success(step)));
  };
  check(
    passed("ci", ["Install dependencies", "Check code and tests", "Check secrets"]),
    "CI の必須検査に未実行または失敗があります。",
  );
  check(passed("decisions", ["Measure decisions"]), "PR の変異計測が未実行または失敗しています。");
}

function merge(number, head) {
  const repo = repoName();
  check(
    git("rev-parse", "HEAD") === head && !git("status", "--porcelain"),
    "手元の HEAD または未コミットの変更を確認してください。",
  );
  const pr = JSON.parse(
    run(
      "gh",
      "pr",
      "view",
      number,
      "--repo",
      repo,
      "--json",
      "number,state,baseRefName,headRefOid,isDraft,headRefName,body,commits",
    ),
  );
  check(
    pr.number === Number(number) &&
      pr.state === "OPEN" &&
      pr.isDraft === false &&
      pr.baseRefName === "main" &&
      pr.headRefOid === head,
    "PR の状態・対象ブランチ・最新 SHA が一致しません。",
  );
  const messages = pr.commits.map((c) => `${c.messageHeadline}\n\n${c.messageBody}`);
  const isOpen = (ref) => {
    const [owner, id] = ref.split("#");
    return (
      owner !== repo.toLowerCase() ||
      run("gh", "issue", "view", id, "--repo", repo, "--json", "state", "--jq", ".state") !== "CLOSED"
    );
  };
  const reason =
    closesBlocker(pr.headRefName, pr.body, messages, repo, isOpen) ?? decisionsBlocker(pr.headRefName, pr.body);
  check(!reason, reason);
  git("fetch", "-q", "origin", "main");
  const base = git("rev-parse", "origin/main");
  git("merge-base", "--is-ancestor", base, head);
  evidence(repo, pr.number, head, pr.headRefName, base, head);
  check(
    git("ls-remote", "origin", "refs/heads/main").split(/\s/)[0] === base,
    "検査中に main が進みました。取り込んで再検査してください。",
  );
  execFileSync("gh", ["pr", "merge", number, "--repo", repo, "--squash", "--match-head-commit", head], {
    stdio: "inherit",
  });
}

function audit(before, after) {
  const repo = repoName();
  check(git("rev-parse", "HEAD") === after, "検査対象が main の更新と一致しません。");
  const commits = git("rev-list", "--reverse", "--first-parent", `${before}..${after}`).split("\n");
  let base = before;
  for (const commit of commits) {
    check(
      shaPattern.test(commit) && git("show", "-s", "--format=%P", commit) === base,
      "main の更新が単一親の履歴と一致しません。",
    );
    const prs = JSON.parse(run("gh", "api", `repos/${repo}/commits/${commit}/pulls`));
    const pr = prs.find((p) => p.merged_at && p.merge_commit_sha === commit && p.base.ref === "main");
    check(pr && shaPattern.test(pr.head.sha), `${commit} のマージ済み PR がありません。`);
    evidence(repo, pr.number, pr.head.sha, pr.head.ref, base, commit);
    base = commit;
  }
}

try {
  const [target, sha, after, ...extra] = process.argv.slice(2);
  check(shaPattern.test(sha) && !extra.length, "PR 番号と審査した40桁の SHA を指定してください。");
  if (target === "--audit" && shaPattern.test(after)) audit(sha, after);
  else {
    check(/^[1-9]\d*$/.test(target) && after === undefined, "node kit/merge.mjs <PR 番号> <審査した SHA>");
    merge(target, sha);
  }
} catch (error) {
  console.error(`マージの確認に失敗しました。\n${error.message}`);
  process.exitCode = 1;
}

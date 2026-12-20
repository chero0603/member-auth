// 週次の変異テスト（定期実行）の見張りの判定。gh の出力を受け取るだけで、何も読み書きしない。
// 失敗・取り消し・時間切れのまま、または定期実行が止まって測られない変更が残らないよう、/issue-run の最初と週 1 回の定期の起動
// （プリセット upkeep）が、これで起票が要るかを決める。開発は止めない
import { isRecord } from "./config.ts";

/** 0: 起票が要る、1: 要らない、2: 調べられない。reason は人に見せる 1 行 */
export type MutationWatch = { code: 0 | 1 | 2; reason: string };

/** 定期実行は週 1 回。遅れを見込んで、これより長く成功していなければ止まったとみなす */
const MAX_DAYS = 8;
const LIMIT = 20;

type Run = { event: string; conclusion: string; status: string; createdAt: string; url: string };
const isRun = (value: unknown): value is Run =>
  isRecord(value) &&
  ["event", "conclusion", "status", "createdAt", "url"].every((key) => typeof value[key] === "string") &&
  !Number.isNaN(Date.parse(String(value["createdAt"])));

/**
 * gh run list --workflow mutation.yml --branch main --json event,conclusion,status,createdAt,url の出力（新しい順。gh が失敗したら
 * null）と今の時刻から、起票が要るか。main での最新の実行（定期・手動）が終わっていて成功でない、または 8 日を超えて成功していなければ 0
 * （成功がまだ無ければ、読んだ実行のうち最も古いものの作成から数える）。
 * まだ 1 度も終わっていなければ（ワークフローを足した直後）1
 */
export function mutationWatch(
  runsJson: string | null,
  now: Date,
  latestSchedule?: () => string | null,
  branch = "main",
): MutationWatch {
  let runs: unknown;
  try {
    runs = runsJson === null ? null : JSON.parse(runsJson);
  } catch {
    runs = null;
  }
  if (!Array.isArray(runs) || !runs.every(isRun)) {
    return { code: 2, reason: "週次の変異テストの実行を調べられなかった" };
  }
  const completed = runs.filter((run) => run.status === "completed");
  if (!completed.length) return { code: 1, reason: `週次の変異テストは、${branch} でまだ 1 度も実行が終わっていない` };
  const latest = completed[0];
  // より新しい実行が動いている・待っているなら（流し直し、同じ concurrency group で取り消された古い実行）、その結果を待つ
  if (latest && latest === runs[0] && latest.conclusion !== "success") {
    return {
      code: 0,
      reason: `週次の変異テストの ${branch} での最新の実行が ${latest.conclusion}（${latest.createdAt}、${latest.url}）。直したら \`gh workflow run mutation --ref ${branch}\` で流し直す（成功するまで、同じ失敗を知らせ続ける）`,
    };
  }
  const success = completed.find((run) => run.conclusion === "success");
  // まだ 1 度も成功していなければ、読んだ実行のうち最も古いもの（最初の実行）から数える
  const since = success ? Date.parse(success.createdAt) : Math.min(...runs.map((run) => Date.parse(run.createdAt)));
  if (now.getTime() - since > MAX_DAYS * 86_400_000) {
    return {
      code: 0,
      reason: `週次の変異テストが ${MAX_DAYS} 日を超えて成功していない（最後の成功: ${success?.createdAt ?? "無し"}）`,
    };
  }
  // 手動実行で復旧しても、スケジュール自体が止まったことは別に知らせる。
  let scheduled = runs.find((run) => run.event === "schedule");
  if (!scheduled && runs.length >= LIMIT) {
    // 手動実行で履歴が埋まっているとき、最古の手動実行から猶予を数え直さない。
    let history: unknown;
    try {
      history = JSON.parse(latestSchedule?.() ?? "null");
    } catch {
      history = null;
    }
    if (!Array.isArray(history) || !history.every(isRun) || history.some((run) => run.event !== "schedule"))
      return { code: 2, reason: "週次の定期起動を調べられなかった" };
    scheduled = history[0];
    if (!scheduled)
      return { code: 0, reason: "定期起動の記録がありません。Actions のスケジュールを確認してください。" };
  }
  const lastStart = scheduled
    ? Date.parse(scheduled.createdAt)
    : Math.min(...runs.map((run) => Date.parse(run.createdAt)));
  if (now.getTime() - lastStart > MAX_DAYS * 86_400_000) {
    return {
      code: 0,
      reason: `週次の変異テストの定期起動を ${MAX_DAYS} 日を超えて確認できません。Actions のスケジュールを確認してください。`,
    };
  }
  return { code: 1, reason: "週次の変異テストは成功しているか、実行中" };
}

/** gh を実行して標準出力を返す（失敗なら null） */
type Gh = (args: string[]) => string | null;

/**
 * 週次の変異テストのワークフローがあれば（hasWorkflow）、main での実行（定期・手動）を gh で調べて判定する。無ければ見張らない（1）。
 * kit/mutation-watch.mjs（/issue-run）と、週 1 回の定期の起動（プリセット upkeep）が使う
 */
export function mutationWatchStatus(hasWorkflow: boolean, gh: Gh, now = new Date(), branch = "main"): MutationWatch {
  if (!hasWorkflow) return { code: 1, reason: "週次の変異テストのワークフローが無いので見張らない" };
  const args = ["run", "list", "--workflow", "mutation.yml", "--branch", branch];
  const fields = ["--json", "event,conclusion,status,createdAt,url"];
  return mutationWatch(
    gh([...args, "--limit", String(LIMIT), ...fields]),
    now,
    () => gh([...args, "--event", "schedule", "--limit", "1", ...fields]),
    branch,
  );
}

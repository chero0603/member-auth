// 確認コードの送信と照合の結果を Workers Analytics Engine に数える（docs/production.md「確認コードの異常の通知」）
import type { Emit } from "../domain/log.ts";
import type { CountFor, Metric } from "../domain/code-outcome.ts";

/**
 * 1 回の要求ごとに作る。同じ処理は最初の 1 点だけ書き、処理名・結果・環境・ロール・件数 1 のほかは書かない。
 * dataset が無ければ数えない。書けなくても例外は出さず、ログに残す
 */
export function securityMetrics(
  dataset: AnalyticsEngineDataset | undefined,
  environment: string,
  emit: Emit,
): CountFor {
  const written = new Set<Metric["operation"]>();
  return (role) =>
    ({ operation, outcome }) => {
      if (!dataset || written.has(operation)) return;
      written.add(operation);
      try {
        dataset.writeDataPoint({ blobs: [operation, outcome, environment, role], doubles: [1], indexes: [operation] });
      } catch {
        emit({ event: "metrics.write_failed" });
      }
    };
}

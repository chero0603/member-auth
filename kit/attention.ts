// 定期の起動が Claude Code を起動するか（kit/attention.mjs）の判定。gh の出力を受け取るだけで、何も読み書きしない
import { isRecord } from "./config.ts";
import type { MutationWatch } from "./mutation-watch.ts";

/** 終了コード（0: 処理するものがある、1: どれも無い、2: 無いと言い切れない）と、その理由 */
export type Attention = { code: 0 | 1 | 2; reasons: string[] };

/** gh の JSON の出力を読む。gh が失敗した（null）か、JSON でなければ null */
const parse = (json: string | null): unknown => {
  if (json === null) return null;
  try {
    return JSON.parse(json);
  } catch {
    return null;
  }
};

/** Dependabot が作った PR の作成者（gh の login） */
const DEPENDABOT = "app/dependabot";

/** 開いている PR の一覧（gh pr list --json number,author の出力）から、Dependabot の PR の番号。形が違えば null */
const dependabotNumbers = (json: string | null): number[] | null => {
  const list = parse(json);
  if (!Array.isArray(list)) return null;
  const prs = list.map((pr) => {
    if (!isRecord(pr) || typeof pr["number"] !== "number" || !Number.isInteger(pr["number"])) return null;
    const author = pr["author"];
    return isRecord(author) && typeof author["login"] === "string"
      ? { number: pr["number"], login: author["login"] }
      : null;
  });
  if (!prs.every((pr) => pr !== null)) return null;
  return prs.filter((pr) => pr.login === DEPENDABOT).map((pr) => pr.number);
};

/** gh run list --limit 1 --json conclusion の出力から、最新の run の conclusion（実行中は空、run が無ければ ""）。読めなければ null */
const latestConclusion = (json: string | null): string | null => {
  const list = parse(json);
  if (!Array.isArray(list)) return null;
  const run: unknown = list[0];
  if (run === undefined) return "";
  return isRecord(run) && typeof run["conclusion"] === "string" ? run["conclusion"] : null;
};

/**
 * 開いている PR（gh pr list の出力）と、main の CI の最新の run（gh run list の出力）と、週次の変異テストの見張りの結果から、
 * 処理するものがあるか。
 * PR は作成者で Dependabot に絞る（gh pr list --author は検索の API で、リポジトリを読めないアカウントでも空の一覧で成功するため）。
 * gh が失敗したときは null を渡す。どれかに処理するものがあれば 0。どれも無いと分かれば 1、どれかを読めなければ 2
 */
export function attention(
  openPrs: string | null,
  latestCiRun: string | null,
  mutation: MutationWatch = { code: 1, reason: "" },
): Attention {
  const numbers = dependabotNumbers(openPrs);
  const conclusion = latestConclusion(latestCiRun);
  const found = [
    ...(numbers?.length ? [`開いている Dependabot の PR: ${numbers.map((n) => `#${n}`).join(", ")}`] : []),
    // /issue-run の手順 1 と同じく、failure だけを赤とする（実行中・取り消しは待つ）
    ...(conclusion === "failure" ? ["main の CI の最新が失敗"] : []),
    // 週次の変異テスト（kit/mutation-watch.ts）の失敗・中断・止まり。起票だけして、ほかの処理は続ける
    ...(mutation.code === 0 ? [mutation.reason] : []),
  ];
  if (found.length) return { code: 0, reasons: found };
  const unknown = [
    ...(numbers === null ? ["開いている Dependabot の PR を調べられなかった"] : []),
    ...(conclusion === null ? ["main の CI の最新を調べられなかった"] : []),
    ...(mutation.code === 2 ? [mutation.reason] : []),
  ];
  if (unknown.length) return { code: 2, reasons: unknown };
  return { code: 1, reasons: ["開いている Dependabot の PR も、main の CI の失敗も、週次の変異テストの起票も無い"] };
}

// GitHub Project の読んだ値からの判定。gh の答えを受け取るだけで、何も読み書きしない。
// 着手できる Issue（kit/project-status.mjs --ready が使い、/issue-loop が --ready --next で読む）。着手してよいかと順序の正本は、GitHub の
// Issue の依存関係（blocked by）と Project（Status・Priority）だけにする
import { isRecord } from "./config.ts";

/** Project の 1 項目（Issue）の、着手できるかの判定に要る値 */
export type ProjectIssue = {
  number: number;
  title: string;
  /** OPEN か CLOSED */
  state: string;
  repository: string;
  status: string | null;
  priority: string | null;
  /** 未解決（開いている）の blocked by の数 */
  openBlockers: number;
  /** まだ閉じていない sub-issue の数（親の Issue は、sub-issue ごとに PR を分けて進めるので、これが 0 になるまで着手しない） */
  openSubIssues: number;
};

/** Priority の順（前ほど先に着手する） */
const PRIORITY = ["critical", "high", "middle", "low"];

/** 単一選択の欄の値（{ name }）の名前。値が無ければ null */
const optionName = (value: unknown) => {
  const name = isRecord(value) ? value["name"] : undefined;
  return typeof name === "string" ? name : null;
};

/** GraphQL の Project の項目（Status・Priority の値と、Issue の中身）から、Issue のものだけを読む。下書きや PR は飛ばす */
export function projectIssues(nodes: unknown[]): ProjectIssue[] {
  return nodes.flatMap((node) => {
    const content = isRecord(node) ? node["content"] : undefined;
    if (!isRecord(node) || !isRecord(content)) return [];
    const { number, title, state, repository, issueDependenciesSummary: deps, subIssuesSummary: subs } = content;
    if (typeof number !== "number" || typeof title !== "string" || typeof state !== "string") return [];
    const repo = isRecord(repository) ? repository["nameWithOwner"] : undefined;
    if (typeof repo !== "string") return [];
    const blockedBy = isRecord(deps) ? deps["blockedBy"] : undefined;
    const openBlockers = typeof blockedBy === "number" ? blockedBy : 0;
    const total = isRecord(subs) ? subs["total"] : undefined;
    const completed = isRecord(subs) ? subs["completed"] : undefined;
    const openSubIssues = typeof total === "number" && typeof completed === "number" ? total - completed : 0;
    const status = optionName(node["Status"]);
    const priority = optionName(node["Priority"]);
    return [{ number, title, state, repository: repo, status, priority, openBlockers, openSubIssues }];
  });
}

/** 並べるときの Priority の位置（無いものと知らない値は最後） */
const rank = (priority: string | null) => {
  const i = PRIORITY.indexOf(priority ?? "");
  return i === -1 ? PRIORITY.length : i;
};

/**
 * 着手できる Issue: repository の Issue で、Status が Todo で、開いていて、未解決の blocked by と閉じていない sub-issue が無いもの。
 * Priority の順（critical → low。無いものは最後）、同じなら番号の小さい順
 */
export function readyIssues(items: ProjectIssue[], repository: string): ProjectIssue[] {
  return (
    items
      .filter(
        (i) =>
          i.repository === repository &&
          i.status === "Todo" &&
          i.state === "OPEN" &&
          i.openBlockers === 0 &&
          i.openSubIssues === 0,
      )
      // filter が新しい配列を返すので、その場で並べ替えてよい
      .sort((a, b) => rank(a.priority) - rank(b.priority) || a.number - b.number)
  );
}

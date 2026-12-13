// GitHub Project の読んだ値からの判定。gh の答えを受け取るだけで、何も読み書きしない。
// - 着手できる Issue（kit/project-status.mjs --ready が使い、/issue-loop が読む）。着手してよいかと順序の正本は、GitHub の
//   Issue の依存関係（blocked by）と Project（Status・Priority）だけにする
// - 振り返り（/process-review）の時期か（kit/project.mjs --review-due が使い、/issue-run と /issue-loop の最後に読む）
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

/**
 * 振り返りの要約（Project の状態更新）の始まり。/process-review が投稿する本文は、これで始める
 * （.claude/skills/process-review/SKILL.md の手順 5。見出しを変えるときは両方を変える）
 */
const REVIEW_HEADING = "## 振り返り";
/** 振り返りの間隔（前回からこれだけたったら、次を行う） */
const REVIEW_INTERVAL_DAYS = 30;
const DAY = 24 * 60 * 60 * 1000;

/** 振り返りの時期か（終了コード 0: 時期が来た、1: まだ、2: 調べられない）と、その理由 */
export type ReviewDue = { code: 0 | 1 | 2; reason: string };

/**
 * Project の状態更新の一覧（GraphQL の statusUpdates の nodes。createdAt と body。本文の無いものは body が null）と今の日時から、
 * 振り返りの時期か。本文が「## 振り返り」で始まるものの最新が 30 日以上前か、1 つも無ければ 0、30 日より新しければ 1。
 * 一覧の形が違えば 2
 */
export function reviewDue(updates: unknown, now: Date): ReviewDue {
  const unknown: ReviewDue = { code: 2, reason: "Project の状態更新の形が違い、前回の振り返りを調べられなかった" };
  if (!Array.isArray(updates)) return unknown;
  let latest: { time: number; createdAt: string } | null = null;
  for (const update of updates) {
    if (!isRecord(update)) return unknown;
    const { createdAt, body } = update;
    if (typeof createdAt !== "string" || (typeof body !== "string" && body !== null)) return unknown;
    const time = Date.parse(createdAt);
    if (Number.isNaN(time)) return unknown;
    if (body?.startsWith(REVIEW_HEADING) && (latest === null || time > latest.time)) latest = { time, createdAt };
  }
  if (latest === null) return { code: 0, reason: "Project の状態更新に、振り返りがまだ無い" };
  const days = Math.floor((now.getTime() - latest.time) / DAY);
  const last = `前回の振り返りは ${latest.createdAt}（${days} 日前）`;
  return now.getTime() - latest.time >= REVIEW_INTERVAL_DAYS * DAY
    ? { code: 0, reason: `${last}。${REVIEW_INTERVAL_DAYS} 日以上たった` }
    : { code: 1, reason: `${last}。${REVIEW_INTERVAL_DAYS} 日たつまで行わない` };
}

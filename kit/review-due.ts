// 振り返り（/process-review）の時期かの判定（kit/project.mjs --review-due が使い、/process-review が読む）。
// Project の状態更新の読んだ値を受け取るだけで、何も読み書きしない
import { isRecord } from "./config.ts";
import { MUTATION_LABEL } from "./metrics.ts";

/**
 * 振り返りの要約（Project の状態更新）の始まり。/process-review が投稿する本文は、これで始める
 * （.claude/skills/process-review/SKILL.md の手順 5。見出しを変えるときは両方を変える）
 */
const REVIEW_HEADING = "## 振り返り";
/** 振り返りの間隔（前回からこれだけたったら、次を行う） */
const REVIEW_INTERVAL_DAYS = 30;
/** 対象の全体に変異を当てる間隔（時間がかかるので、振り返りのたびには行わない） */
const MUTATION_INTERVAL_DAYS = 90;
const DAY = 24 * 60 * 60 * 1000;

/** 振り返りの時期か（終了コード 0: 時期が来た、1: まだ、2: 調べられない）と、その理由 */
export type ReviewDue = { code: 0 | 1 | 2; reason: string };

/**
 * Project の状態更新の一覧（GraphQL の statusUpdates の nodes。createdAt と body。本文の無いものは body が null）と今の日時から、
 * 振り返りの時期か。本文が「## 振り返り」で始まるものの最新が 30 日以上前か、1 つも無ければ 0、30 日より新しければ 1。
 * 一覧の形が違えば 2。理由には、数字を出すコマンドを添える（全体に変異を当てた振り返りが 90 日以内に無ければ --mutation つき）
 */
export function reviewDue(updates: unknown, now: Date): ReviewDue {
  const unknown: ReviewDue = { code: 2, reason: "Project の状態更新の形が違い、前回の振り返りを調べられなかった" };
  if (!Array.isArray(updates)) return unknown;
  const reviews: { time: number; createdAt: string; body: string }[] = [];
  for (const update of updates) {
    if (!isRecord(update)) return unknown;
    const { createdAt, body } = update;
    if (typeof createdAt !== "string" || (typeof body !== "string" && body !== null)) return unknown;
    const time = Date.parse(createdAt);
    if (Number.isNaN(time)) return unknown;
    if (body?.startsWith(REVIEW_HEADING)) reviews.push({ time, createdAt, body });
  }
  const measured = reviews.some(
    ({ time, body }) => body.includes(MUTATION_LABEL) && now.getTime() - time < MUTATION_INTERVAL_DAYS * DAY,
  );
  const numbers = measured
    ? "数字は node kit/metrics.mjs で出す"
    : "数字は node kit/metrics.mjs --mutation で出す（1 時間以上かかることがあるので裏で。終わるまで作業ツリーを変えない）";
  const [latest] = reviews.sort((a, b) => b.time - a.time);
  if (!latest) return { code: 0, reason: `Project の状態更新に、振り返りがまだ無い。${numbers}` };
  const days = Math.floor((now.getTime() - latest.time) / DAY);
  const last = `前回の振り返りは ${latest.createdAt}（${days} 日前）`;
  return now.getTime() - latest.time >= REVIEW_INTERVAL_DAYS * DAY
    ? { code: 0, reason: `${last}。${REVIEW_INTERVAL_DAYS} 日以上たった。${numbers}` }
    : { code: 1, reason: `${last}。${REVIEW_INTERVAL_DAYS} 日たつまで行わない。${numbers}` };
}

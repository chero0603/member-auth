// GitHub Project（kit.config.json の project）そのものへの操作。Issue ごとの Status・Priority は kit/project-status.mjs。
// 使い方: node kit/project.mjs --status-update <ファイル>  … ファイルの中身（Markdown）を、Project の状態更新に投稿する
//                                                         （/process-review が振り返りの要約を残す。リポジトリのファイルには残さない）
//         node kit/project.mjs --review-due               … 状態更新のうち「## 振り返り」で始まるものの最新が 30 日以上前か、
//                                                         1 つも無ければ 0、30 日より新しければ 1、調べられなければ 2 で終わる
//                                                         （判定は kit/review-due.ts。/process-review が読む）
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { loadConfig } from "./load-config.mjs";
import { reviewDue } from "./review-due.ts";

const USAGE = "使い方: node kit/project.mjs --status-update <ファイル> / node kit/project.mjs --review-due";
const args = process.argv.slice(2);
const REVIEW_DUE = args[0] === "--review-due";
// --review-due の 1 は「まだ」なので、使い方の誤りと調べられないときは 2 で終える（「まだ」と取り違えないため）
const fail = (message) => {
  console.error(message);
  process.exit(REVIEW_DUE ? 2 : 1);
};

if (REVIEW_DUE ? args.length !== 1 : args[0] !== "--status-update" || args.length !== 2) fail(USAGE);
let body;
if (!REVIEW_DUE) {
  const file = args[1];
  try {
    body = readFileSync(file, "utf8").trim();
  } catch (e) {
    fail(`${file} を読めません（${e.message}）。`);
  }
  if (!body) fail(`${file} が空です。振り返りの要約を書いてから実行してください。`);
}

let config;
try {
  config = loadConfig();
} catch (e) {
  // 例外のまま終わると終了コードが 1 になり、--review-due では「まだ」と取り違えるので、fail で終える
  fail(e.message);
}
if (!config.project)
  fail("kit.config.json に project（Issue を管理する GitHub の Project）がありません。書き足してください。");
const { owner, number } = config.project;
/**
 * GraphQL を変数つきで呼ぶ（値は -f（文字列）・-F（数）で渡し、問い合わせの文に埋め込まない）。答えの data と、gh が失敗した
 * ときの誤りの文を返す。GitHub は見つからない項目を errors で知らせ、gh はそのとき終了コード 1 で終わるが、答えの data は
 * 標準出力に出るので、終了コードによらず読む
 */
const graphql = (query, variables) => {
  const r = spawnSync("gh", ["api", "graphql", "-f", `query=${query}`, ...variables], { encoding: "utf8" });
  let data = null;
  try {
    data = JSON.parse(r.stdout ?? "").data ?? null;
  } catch {
    // 答えが JSON でない（gh を動かせない、ネットワークの誤りなど）。下の error で知らせる
  }
  const error = r.status === 0 ? null : (r.stderr || r.error?.message || "").trim() || `終了コード ${r.status}`;
  return { data, error };
};

const lookup = graphql(
  `query($owner: String!, $number: Int!) {
    repositoryOwner(login: $owner) { ... on ProjectV2Owner { projectV2(number: $number) { id url } } }
  }`,
  ["-f", `owner=${owner}`, "-F", `number=${number}`],
);
const project = lookup.data?.repositoryOwner?.projectV2;
if (!project) {
  // owner が無いときは data の repositoryOwner が null、番号が無いときは projectV2 が null（どちらも data は読める）
  if (lookup.error && !lookup.data) fail(`Project を読めませんでした（${lookup.error}）。`);
  fail(`Project（${owner} の ${number}）が見つかりません。kit.config.json の project を確かめてください。`);
}

// ---------- 振り返りの時期 ----------

/** 状態更新の 1 ページ（statusUpdates）が、一覧と、続きを読む位置（次のページがあるとき）を持つか */
const readable = (connection) =>
  Array.isArray(connection?.nodes) &&
  typeof connection.pageInfo?.hasNextPage === "boolean" &&
  (!connection.pageInfo.hasNextPage || typeof connection.pageInfo.endCursor === "string");

if (REVIEW_DUE) {
  // 状態更新は、並びによらず判定できるよう、すべてのページを読む（振り返りは 30 日に 1 回なので多くない）
  const updates = [];
  let after = null;
  do {
    const page = graphql(
      `query($project: ID!, $after: String) {
        node(id: $project) { ... on ProjectV2 {
          statusUpdates(first: 100, after: $after) { pageInfo { hasNextPage endCursor } nodes { createdAt body } }
        } }
      }`,
      ["-f", `project=${project.id}`, ...(after ? ["-f", `after=${after}`] : [])],
    );
    const connection = page.data?.node?.statusUpdates;
    if (page.error || !readable(connection))
      fail(`状態更新を読めませんでした（${page.error ?? "答えの statusUpdates の形が違います"}）。`);
    updates.push(...connection.nodes);
    after = connection.pageInfo.hasNextPage ? connection.pageInfo.endCursor : null;
  } while (after);
  const result = reviewDue(updates, new Date());
  console.log(result.reason);
  process.exit(result.code);
}

// ---------- 状態更新の投稿 ----------

const posted = graphql(
  `mutation($project: ID!, $body: String!) {
    createProjectV2StatusUpdate(input: { projectId: $project, body: $body }) { statusUpdate { createdAt } }
  }`,
  ["-f", `project=${project.id}`, "-f", `body=${body}`],
);
const statusUpdate = posted.data?.createProjectV2StatusUpdate?.statusUpdate;
if (posted.error || !statusUpdate)
  fail(`状態更新に投稿できませんでした（${posted.error ?? "答えに statusUpdate がありません"}）。`);
console.log(`Project の状態更新に投稿しました（${statusUpdate.createdAt}）: ${project.url}`);

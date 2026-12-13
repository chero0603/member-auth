// GitHub Project（kit.config.json の project）そのものへの操作。Issue ごとの Status・Priority は kit/project-status.mjs。
// 使い方: node kit/project.mjs --status-update <ファイル>  … ファイルの中身（Markdown）を、Project の状態更新に投稿する
//                                                         （/retro が振り返りの要約を残す。リポジトリのファイルには残さない）
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { loadConfig } from "./load-config.mjs";

const fail = (message) => {
  console.error(message);
  process.exit(1);
};

const [flag, file, ...rest] = process.argv.slice(2);
if (flag !== "--status-update" || !file || rest.length) fail("使い方: node kit/project.mjs --status-update <ファイル>");
let body;
try {
  body = readFileSync(file, "utf8").trim();
} catch (e) {
  fail(`${file} を読めません（${e.message}）。`);
}
if (!body) fail(`${file} が空です。振り返りの要約を書いてから実行してください。`);

const { owner, number } = loadConfig().project;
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

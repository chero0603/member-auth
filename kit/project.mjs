// GitHub Project（kit.config.json の project）そのものへの操作。Issue ごとの Status・Priority は kit/project-status.mjs。
// 使い方: node kit/project.mjs --status-update <ファイル>  … ファイルの中身（Markdown）を、Project の状態更新に投稿する
//                                                         （/retro が振り返りの要約を残す。リポジトリのファイルには残さない）
import { execFileSync } from "node:child_process";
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
/** GraphQL を変数つきで呼ぶ（値は -f（文字列）・-F（数）で渡し、問い合わせの文に埋め込まない） */
const graphql = (query, variables) =>
  JSON.parse(execFileSync("gh", ["api", "graphql", "-f", `query=${query}`, ...variables], { encoding: "utf8" })).data;

const project = graphql(
  `query($owner: String!, $number: Int!) {
    repositoryOwner(login: $owner) { ... on ProjectV2Owner { projectV2(number: $number) { id url } } }
  }`,
  ["-f", `owner=${owner}`, "-F", `number=${number}`],
).repositoryOwner?.projectV2;
if (!project) fail(`Project（${owner} の ${number}）が見つかりません。kit.config.json の project を確かめてください。`);

const { statusUpdate } = graphql(
  `mutation($project: ID!, $body: String!) {
    createProjectV2StatusUpdate(input: { projectId: $project, body: $body }) { statusUpdate { createdAt } }
  }`,
  ["-f", `project=${project.id}`, "-f", `body=${body}`],
).createProjectV2StatusUpdate;
console.log(`Project の状態更新に投稿しました（${statusUpdate.createdAt}）: ${project.url}`);

// Issue の Project（chero0603 の「member-auth」）での Status と Priority を表示する・動かす。
// 使い方: node scripts/project-status.mjs <Issue 番号>         … 今の Status・Priority、種類、未解決の blocked by を表示
//         node scripts/project-status.mjs <Issue 番号> <値>    … Status（例: "In progress"）か Priority（例: high）を動かす
// Status と Priority の選択肢は名前が重ならないので、値がどちらの選択肢かで動かす欄を決める。
import { execFileSync } from "node:child_process";

const OWNER = "chero0603";
const REPO = "member-auth";
const PROJECT_NUMBER = 2;
const FIELDS = ["Status", "Priority"];

const [issueArg, value] = process.argv.slice(2);
if (!issueArg || !/^\d+$/.test(issueArg)) {
  console.error("使い方: node scripts/project-status.mjs <Issue 番号> [Status か Priority の値]");
  process.exit(1);
}
const issue = Number(issueArg);

const gh = (args) => execFileSync("gh", args, { encoding: "utf8" });
const graphql = (query) => JSON.parse(gh(["api", "graphql", "-f", `query=${query}`])).data;
// 欄ごとの今の値を、欄の名前で引けるようにする（例: values.Priority）
const valueSelections = FIELDS.map(
  (f) => `${f}: fieldValueByName(name: "${f}") { ... on ProjectV2ItemFieldSingleSelectValue { name } }`,
).join(" ");

const data = graphql(`query {
  repository(owner: "${OWNER}", name: "${REPO}") {
    issue(number: ${issue}) {
      title state issueType { name }
      projectItems(first: 10) { nodes { id project { id number } ${valueSelections} } }
    }
  }
}`);
const found = data.repository.issue;
if (!found) {
  console.error(`#${issue} が見つかりません。`);
  process.exit(1);
}
const item = found.projectItems.nodes.find((n) => n.project.number === PROJECT_NUMBER);
if (!item) {
  console.error(`#${issue} は Project に入っていません。`);
  process.exit(1);
}
const current = (field) => item[field]?.name ?? "（なし）";

// ---------- 表示 ----------

if (!value) {
  const blockers = JSON.parse(gh(["api", `repos/${OWNER}/${REPO}/issues/${issue}/dependencies/blocked_by`]))
    .filter((b) => b.state === "open")
    .map((b) => `#${b.number}`);
  console.log(`#${issue} ${found.title}`);
  console.log(
    `状態: ${found.state} / Status: ${current("Status")} / Priority: ${current("Priority")} / 種類: ${found.issueType?.name ?? "（なし）"}`,
  );
  console.log(`未解決の blocked by: ${blockers.length ? blockers.join(", ") : "なし"}`);
  process.exit(0);
}

// ---------- 動かす ----------

const project = graphql(`query {
  user(login: "${OWNER}") { projectV2(number: ${PROJECT_NUMBER}) {
    ${FIELDS.map((f) => `${f}: field(name: "${f}") { ... on ProjectV2SingleSelectField { id name options { id name } } }`).join(" ")}
  } }
}`).user.projectV2;
const field = FIELDS.map((f) => project[f]).find((f) => f.options.some((o) => o.name === value));
if (!field) {
  const choices = FIELDS.map((f) => `${f}: ${project[f].options.map((o) => o.name).join(" / ")}`).join("、");
  console.error(`「${value}」は Status にも Priority にもありません（${choices}）。`);
  process.exit(1);
}
const option = field.options.find((o) => o.name === value);
gh([
  "project",
  "item-edit",
  "--project-id",
  item.project.id,
  "--id",
  item.id,
  "--field-id",
  field.id,
  "--single-select-option-id",
  option.id,
]);
console.log(`#${issue} ${field.name}: ${current(field.name)} → ${value}`);

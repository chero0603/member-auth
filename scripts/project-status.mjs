// Issue の Project（chero0603 の「member-auth」）での Status を表示する・動かす。
// 使い方: node scripts/project-status.mjs <Issue 番号>            … 今の Status、種類、未解決の blocked by を表示
//         node scripts/project-status.mjs <Issue 番号> <Status>   … Status を動かす（例: "In progress"）
import { execFileSync } from "node:child_process";

const OWNER = "chero0603";
const REPO = "member-auth";
const PROJECT_NUMBER = 2;

const [issueArg, statusName] = process.argv.slice(2);
if (!issueArg || !/^\d+$/.test(issueArg)) {
  console.error("使い方: node scripts/project-status.mjs <Issue 番号> [Status]");
  process.exit(1);
}
const issue = Number(issueArg);

const gh = (args) => execFileSync("gh", args, { encoding: "utf8" });
const graphql = (query) => JSON.parse(gh(["api", "graphql", "-f", `query=${query}`])).data;

const data = graphql(`query {
  repository(owner: "${OWNER}", name: "${REPO}") {
    issue(number: ${issue}) {
      title state issueType { name }
      projectItems(first: 10) {
        nodes { id project { id number } fieldValueByName(name: "Status") { ... on ProjectV2ItemFieldSingleSelectValue { name } } }
      }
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

if (!statusName) {
  const blockers = JSON.parse(gh(["api", `repos/${OWNER}/${REPO}/issues/${issue}/dependencies/blocked_by`]))
    .filter((b) => b.state === "open")
    .map((b) => `#${b.number}`);
  console.log(`#${issue} ${found.title}`);
  console.log(
    `状態: ${found.state} / Status: ${item.fieldValueByName?.name ?? "（なし）"} / 種類: ${found.issueType?.name ?? "（なし）"}`,
  );
  console.log(`未解決の blocked by: ${blockers.length ? blockers.join(", ") : "なし"}`);
  process.exit(0);
}

const fields = graphql(`query {
  user(login: "${OWNER}") { projectV2(number: ${PROJECT_NUMBER}) {
    field(name: "Status") { ... on ProjectV2SingleSelectField { id options { id name } } }
  } }
}`).user.projectV2.field;
const option = fields.options.find((o) => o.name === statusName);
if (!option) {
  console.error(`Status「${statusName}」はありません（${fields.options.map((o) => o.name).join(" / ")}）。`);
  process.exit(1);
}
gh([
  "project",
  "item-edit",
  "--project-id",
  item.project.id,
  "--id",
  item.id,
  "--field-id",
  fields.id,
  "--single-select-option-id",
  option.id,
]);
console.log(`#${issue}: ${item.fieldValueByName?.name ?? "（なし）"} → ${statusName}`);

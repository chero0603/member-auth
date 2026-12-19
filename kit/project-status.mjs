// Issue の Project（kit.config.json の project）での Status と Priority を表示する・動かす。
// 使い方: node kit/project-status.mjs <Issue 番号>         … 今の Status・Priority、種類、未解決の blocked by を表示
//         node kit/project-status.mjs <Issue 番号> <値>    … Status（例: "In progress"）か Priority（例: high）を動かす
//         node kit/project-status.mjs --ready               … 着手できる Issue（Todo で、開いていて、未解決の blocked by と
//                                                             閉じていない sub-issue が無い）を、
//                                                             Priority の順に 1 行ずつ表示（判定は kit/project.ts）
//         node kit/project-status.mjs --ready --next [--parallel] [--assigned <番号,…>] [--running <番号,…>] [--only <番号,…>]
//                                                           … 着手できる Issue のうち、/issue-loop が次に任せるものを同じ形で表示
//                                                             （一度任せたものと作業中のものを除き、作業中と合わせて逐次は 1 本、
//                                                             --parallel は 3 本まで。--only は人が選んだ番号。判定は kit/issue-loop.ts）
// Status と Priority の選択肢は名前が重ならないので、値がどちらの選択肢かで動かす欄を決める。
// 値を付ける Issue が Project に入っていなければ、先に Project に入れる（起票の後に Priority を付けるときなど）。
// sub-issue を In progress にしたときは、親の Issue が着手前（Backlog・Todo）なら、親も In progress にする。
import { execFileSync } from "node:child_process";
import { nextAssignments, parseNextArgs } from "./issue-loop.ts";
import { loadConfig, repoName } from "./load-config.mjs";
import { projectIssues, readyIssues } from "./project.ts";

const { project } = loadConfig();
if (!project) {
  console.error(
    "kit.config.json に project（Issue を管理する GitHub の Project）がありません。書き足してから実行してください。",
  );
  process.exit(1);
}
const { owner: OWNER, number: PROJECT } = project;
const REPO = repoName();
const [REPO_OWNER, REPO_NAME] = REPO.split("/");
const FIELDS = ["Status", "Priority"];

const [issueArg, value, ...rest] = process.argv.slice(2);
const READY = issueArg === "--ready" && (!value || value === "--next");
const next = READY && value === "--next" ? parseNextArgs(rest) : null;
if ((!READY && !/^\d+$/.test(issueArg ?? "")) || (READY && value && !next)) {
  console.error(
    "使い方: node kit/project-status.mjs <Issue 番号> [Status か Priority の値] / node kit/project-status.mjs --ready" +
      " / node kit/project-status.mjs --ready --next [--parallel] [--assigned <番号,…>] [--running <番号,…>] [--only <番号,…>]",
  );
  process.exit(1);
}
const issue = Number(issueArg);

const gh = (args) => execFileSync("gh", args, { encoding: "utf8" });
const graphql = (query) => JSON.parse(gh(["api", "graphql", "-f", `query=${query}`])).data;
// 欄ごとの今の値を、欄の名前の別名で項目に入れる（例: item.Priority。下の current() で読む）
const valueSelections = FIELDS.map(
  (f) => `${f}: fieldValueByName(name: "${f}") { ... on ProjectV2ItemFieldSingleSelectValue { name } }`,
).join(" ");

// ---------- 着手できる Issue ----------

if (READY) {
  const nodes = [];
  let after = null;
  do {
    const cursor = after ? `, after: "${after}"` : "";
    const page = graphql(`query {
      repositoryOwner(login: "${OWNER}") { ... on ProjectV2Owner { projectV2(number: ${PROJECT}) {
        items(first: 100${cursor}) { pageInfo { hasNextPage endCursor } nodes {
          ${valueSelections}
          content { ... on Issue {
            number title state repository { nameWithOwner } issueDependenciesSummary { blockedBy }
            subIssuesSummary { total completed }
          } }
        } }
      } } }
    }`).repositoryOwner.projectV2.items;
    nodes.push(...page.nodes);
    after = page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null;
  } while (after);
  const ready = readyIssues(projectIssues(nodes), REPO);
  const line = (i) => `#${i.number} ${i.priority ?? "（なし）"} ${i.title}`;
  if (next) {
    const numbers = ready.map((i) => i.number).filter((n) => !next.only || next.only.includes(n));
    const chosen = nextAssignments(numbers, next, next.limit).map((n) => line(ready.find((i) => i.number === n)));
    console.log(chosen.length ? chosen.join("\n") : "任せられる Issue はありません。");
    process.exit(0);
  }
  const lines = ready.map(line);
  console.log(lines.length ? lines.join("\n") : "着手できる Issue はありません。");
  process.exit(0);
}

/** Issue の題・状態・種類・親の番号と、この Project での項目（Project に入っていなければ item は undefined）。Issue が無ければ null */
const loadIssue = (number) => {
  const found = graphql(`query {
    repository(owner: "${REPO_OWNER}", name: "${REPO_NAME}") {
      issue(number: ${number}) {
        title state issueType { name } parent { number }
        projectItems(first: 10) { nodes { id project { id number } ${valueSelections} } }
      }
    }
  }`).repository.issue;
  return found && { ...found, item: found.projectItems.nodes.find((n) => n.project.number === PROJECT) };
};
const valueOf = (projectItem, field) => projectItem[field]?.name ?? "（なし）";

let found = loadIssue(issue);
if (!found) {
  console.error(`#${issue} が見つかりません。`);
  process.exit(1);
}
if (!found.item && value) {
  // 値を付けるときだけ、Project に入れる（表示だけのときは Project を変えない）
  gh(["project", "item-add", String(PROJECT), "--owner", OWNER, "--url", `https://github.com/${REPO}/issues/${issue}`]);
  console.log(`#${issue} を Project に入れました。`);
  found = loadIssue(issue);
}
const { item } = found;
if (!item) {
  console.error(`#${issue} は Project に入っていません。`);
  process.exit(1);
}
const current = (field) => valueOf(item, field);

// ---------- 表示 ----------

if (!value) {
  const blockers = JSON.parse(gh(["api", `repos/${REPO}/issues/${issue}/dependencies/blocked_by`]))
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

// 欄は名前を指定せず一覧から探す（field(name:) は無い名前で API がエラーを返し、Status まで動かせなくなるため）。
// 単一選択の欄として見つかったもの（無い・名前が違う・種類が違う欄は除く）だけから探し、
// Priority の欄が無くても Status は今までどおり動かせるようにする。Project の owner はユーザーでも organization でもよい
const fields = graphql(`query {
  repositoryOwner(login: "${OWNER}") { ... on ProjectV2Owner { projectV2(number: ${PROJECT}) {
    fields(first: 50) { nodes { ... on ProjectV2SingleSelectField { id name options { id name } } } }
  } } }
}`).repositoryOwner.projectV2.fields.nodes.filter((f) => FIELDS.includes(f.name) && Array.isArray(f.options));
const field = fields.find((f) => f.options.some((o) => o.name === value));
if (!field) {
  const choices = fields.map((f) => `${f.name}: ${f.options.map((o) => o.name).join(" / ")}`).join("、");
  const missing = FIELDS.filter((name) => !fields.some((f) => f.name === name));
  const note = missing.length ? `。Project に単一選択の欄「${missing.join("」「")}」が見つかりません` : "";
  console.error(`「${value}」は ${FIELDS.join(" にも ")} にもありません（${choices}）${note}。`);
  process.exit(1);
}
const option = field.options.find((o) => o.name === value);
const setOption = (projectItem) =>
  gh([
    "project",
    "item-edit",
    "--project-id",
    projectItem.project.id,
    "--id",
    projectItem.id,
    "--field-id",
    field.id,
    "--single-select-option-id",
    option.id,
  ]);
setOption(item);
console.log(`#${issue} ${field.name}: ${current(field.name)} → ${value}`);

// sub-issue に着手したら、着手前の親も着手中にする。親がすでに先へ進んでいる（In progress 以降）ときは動かさない
const STARTED = "In progress";
const NOT_STARTED = ["Backlog", "Todo"];
if (field.name === "Status" && value === STARTED && found.parent) {
  const parentNumber = found.parent.number;
  const parentItem = loadIssue(parentNumber)?.item;
  if (!parentItem) {
    console.log(`親の #${parentNumber} は Project に入っていないので、動かしません。`);
  } else if (NOT_STARTED.includes(valueOf(parentItem, "Status"))) {
    setOption(parentItem);
    console.log(`親の #${parentNumber} Status: ${valueOf(parentItem, "Status")} → ${value}`);
  }
}

// 人向けの解説（/explain-changes が書く Markdown）を、PR が閉じた Issue の artifact に出す（#294）。
// 使い方: node kit/explain-publish.mjs <Markdown のファイル> <PR 番号>...
// Issue ごとに、名前が「変更の解説」の artifact を 1 つ持つ。あれば中身を置き換え（GitHub が版の履歴を残す）、無ければ作る。
// その Issue を閉じる PR のうち、URL をまだコメントしていない PR にだけコメントする（作った後にコメントが失敗しても、もう一度
// 出せば貼られる）。gh の `gh issue artifact` を使うので、どの AI エージェントでも同じに出せる。gh が 2.103.0 より古ければ、
// 何も書かずに 1 で止まる
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";

const NAME = "変更の解説";
const MIN = [2, 103, 0];
const USAGE = "使い方: node kit/explain-publish.mjs <Markdown のファイル> <PR 番号>...";

const stop = (message) => {
  console.error(message);
  process.exit(1);
};
const gh = (...args) => {
  const r = spawnSync("gh", args, { encoding: "utf8" });
  if (r.status !== 0)
    stop(`gh ${args.slice(0, 3).join(" ")} が失敗しました（${(r.stderr ?? r.error?.message ?? "").trim()}）。`);
  return r.stdout;
};

const [file, ...prs] = process.argv.slice(2);
if (!file || !prs.length || !prs.every((pr) => /^\d+$/.test(pr))) stop(USAGE);
if (!existsSync(file) || !statSync(file).isFile() || !readFileSync(file, "utf8").trim())
  stop(`解説のファイル ${file} が無いか、空です。\n${USAGE}`);
// 図は Mermaid で 1 つ以上（GitHub が描く。/explain-changes の「図は 1 つ以上」をここで止める）
if (!/^```mermaid[ \t]*$/m.test(readFileSync(file, "utf8")))
  stop("解説に図（```mermaid のブロック）がありません。仕組みの動きを Mermaid の図で 1 つ以上足してください。");

const version = /gh version (\d+)\.(\d+)\.(\d+)/.exec(gh("--version"))?.slice(1).map(Number);
const older = (v) => {
  for (const [i, n] of v.entries()) if (n !== MIN[i]) return n < MIN[i];
  return false;
};
if (!version || older(version))
  stop(
    `gh が ${version?.join(".") ?? "版の分からないもの"} です。Issue の artifact に出すには ${MIN.join(".")} 以上が要ります。人に gh の更新を頼んでください。`,
  );

// Issue（URL）ごとに、それを閉じる PR を集める。PR が Issue を閉じなければ、どこにも書かずに止まる
const closers = new Map();
const commented = new Map();
for (const pr of prs) {
  const { closingIssuesReferences: issues, comments } = JSON.parse(
    gh("pr", "view", pr, "--json", "closingIssuesReferences,comments"),
  );
  if (!issues.length)
    stop(`PR #${pr} が閉じる Issue がありません（本文の Closes #<番号>）。解説の出し先が決まらないので止めます。`);
  for (const { url } of issues) closers.set(url, [...(closers.get(url) ?? []), pr]);
  commented.set(
    pr,
    comments.map((comment) => comment.body),
  );
}

const artifactOf = (issue) =>
  JSON.parse(gh("issue", "artifact", "list", issue, "--json", "number,name,url")).find(
    (artifact) => artifact.name === NAME,
  );
for (const [issue, closing] of closers) {
  const found = artifactOf(issue);
  if (found) gh("issue", "artifact", "edit", issue, String(found.number), "--body-file", file);
  else gh("issue", "artifact", "create", issue, "--body-file", file, "--name", NAME);
  const { url } = found ?? artifactOf(issue) ?? stop(`${issue} に「${NAME}」を作りましたが、一覧に見つかりません。`);
  // 後ろに英数字か / が続くのは別の URL（/artifacts/1 に対する /artifacts/10 など）なので、コメント済みに数えない（#300）
  const same = new RegExp(`${RegExp.escape(url)}(?![A-Za-z0-9/])`);
  const missing = closing.filter((pr) => !commented.get(pr).some((body) => same.test(body)));
  for (const pr of missing) gh("pr", "comment", pr, "--body", `${NAME}: ${url}`);
  const action = found ? "置き換えました（前の版は履歴に残ります）" : "作りました";
  const notice = missing.length ? `。PR #${missing.join("・#")} に URL をコメントしました` : "";
  console.log(`${issue} の「${NAME}」を${action}${notice}: ${url}`);
}

// Claude Code 向けの文書（CLAUDE.md と .claude/ の Markdown）と、人と Claude Code の両方が読む文書（README.md と docs/ の
// Markdown）が膨らまず、古くならないように確かめる（npm run check の一部）。
// - 文字数の上限（Claude Code 向けは合計と 1 ファイル。README.md・docs/ は 1 ファイル）
// - 文書に書いたリポジトリのパスが実在すること
// - スキルとエージェントの frontmatter（name がファイルの名前と同じ、description がある）
// 上限を上げるにはこのファイルを編集し、PR の説明に理由を書く（審査で見る）。
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";

// 2026-12-12 に書き直したときの量（合計 11,723、最大は CLAUDE.md の 2,720）に、約 1 割の余裕を足した値
const TOTAL_LIMIT = 13000;
const FILE_LIMIT = 3000;
// README.md と docs/ の 1 ファイルの上限。1 回の Read で読める量（約 25,000 トークン）に収める
const SHARED_FILE_LIMIT = 20000;

// パスとして確かめる語: リポジトリの直下のディレクトリで始まるものと、ディレクトリの付かないファイル名
const PATH =
  /^(?:(?:\.claude|\.github|\.githooks|docs|scripts|src|test|migrations)\/[\w./-]+|[\w.-]+\.(?:md|json|jsonc|yaml|yml)|\.nvmrc)$/;
// <番号>・*.client.js などの書き方の見本は、実在するファイルではないので確かめない
const PLACEHOLDER = /[<>*…{}$]/;

// 読むのは Claude Code が読み込む 3 つのディレクトリだけ（.claude/worktrees/ などのリポジトリの写しは数えない）
const DIRS = [".claude/agents", ".claude/rules", ".claude/skills"];
const docs = [
  "CLAUDE.md",
  ...DIRS.flatMap((dir) =>
    readdirSync(dir, { recursive: true, encoding: "utf8" })
      .filter((f) => f.endsWith(".md"))
      .map((f) => join(dir, f)),
  ),
].sort((a, b) => a.localeCompare(b));
// 人と Claude Code の両方が読む文書。合計の上限には数えない（毎回は読み込まれないため）
const shared = [
  "README.md",
  ...(existsSync("docs") ? readdirSync("docs", { recursive: true, encoding: "utf8" }) : [])
    .filter((f) => f.endsWith(".md"))
    .map((f) => join("docs", f)),
].filter((f) => existsSync(f));

const problems = [];
let total = 0;

/** 文書に書いたパス（`…` の中）が実在するか */
const checkPaths = (file, text) =>
  text.split("\n").forEach((line, i) => {
    for (const [, span] of line.matchAll(/`([^`]+)`/g)) {
      for (const word of span.split(/\s+/)) {
        const path = word.replace(/[),.:;]+$/, "");
        if (!PATH.test(path) || PLACEHOLDER.test(path)) continue;
        // リポジトリの直下からのパスか、その文書と同じディレクトリのファイル（スキルの中の補助のファイルなど）
        if (!existsSync(path) && !existsSync(join(dirname(file), path))) {
          problems.push(`${file}:${i + 1}: ${path} がありません`);
        }
      }
    }
  });

for (const file of docs) {
  const text = readFileSync(file, "utf8");
  const length = [...text].length;
  total += length;
  if (length > FILE_LIMIT) problems.push(`${file}: ${length} 文字（1 ファイルの上限 ${FILE_LIMIT}）`);
  checkPaths(file, text);
}
for (const file of shared) {
  const text = readFileSync(file, "utf8");
  const length = [...text].length;
  if (length > SHARED_FILE_LIMIT) problems.push(`${file}: ${length} 文字（1 ファイルの上限 ${SHARED_FILE_LIMIT}）`);
  checkPaths(file, text);
}
if (total > TOTAL_LIMIT) problems.push(`合計 ${total} 文字（上限 ${TOTAL_LIMIT}）`);

// frontmatter の name と description。name はスキルならディレクトリ名、エージェントならファイル名と同じにする
const frontmatter = (file) => {
  const head = /^---\n([\s\S]*?)\n---\n/.exec(readFileSync(file, "utf8"))?.[1] ?? "";
  return Object.fromEntries(head.split("\n").map((l) => /^([\w-]+):\s*(.*)$/.exec(l)?.slice(1) ?? []));
};
const named = [
  ...readdirSync(".claude/skills").map((d) => [join(".claude/skills", d, "SKILL.md"), d]),
  ...readdirSync(".claude/agents")
    .filter((f) => f.endsWith(".md"))
    .map((f) => [join(".claude/agents", f), basename(f, ".md")]),
];
for (const [file, name] of named) {
  if (!existsSync(file)) {
    problems.push(`${dirname(file)}: SKILL.md がありません`);
    continue;
  }
  const meta = frontmatter(file);
  if (meta.name !== name) problems.push(`${file}: frontmatter の name を「${name}」にしてください`);
  if (!meta.description) problems.push(`${file}: frontmatter に description がありません`);
}

if (problems.length) {
  console.error(
    "Claude Code 向けの文書に問題があります。上限に当たったときは、足す前に削るか、規則を構造（型・lint・テスト・フック）に移してください。上限を上げるときは、PR の説明に理由を書いてください（scripts/check-docs.mjs）。\n",
  );
  for (const p of problems) console.error(`  ${p}`);
  process.exit(1);
}

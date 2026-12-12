// Claude Code 向けの文書（CLAUDE.md と .claude/ の Markdown）が膨らまず、古くならないように確かめる（npm run check の一部）。
// - 文字数の上限（合計と 1 ファイル）
// - 文書に書いたリポジトリのパスが実在すること
// - スキルとエージェントの frontmatter（name がファイルの名前と同じ、description がある）
// 上限を上げるにはこのファイルを編集する。.claude/settings.json の ask で人の承認が要る。
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";

// 2026-12-12 に書き直したときの量（合計 11,723、最大は CLAUDE.md の 2,720）に、約 1 割の余裕を足した値
const TOTAL_LIMIT = 13000;
const FILE_LIMIT = 3000;

// パスとして確かめる語: リポジトリの直下のディレクトリで始まるものと、ディレクトリの付かないファイル名
const PATH =
  /^(?:(?:\.claude|\.github|\.githooks|scripts|src|test|migrations)\/[\w./-]+|[\w.-]+\.(?:md|json|jsonc|yaml|yml)|\.nvmrc)$/;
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

const problems = [];
let total = 0;

for (const file of docs) {
  const text = readFileSync(file, "utf8");
  const length = [...text].length;
  total += length;
  if (length > FILE_LIMIT) problems.push(`${file}: ${length} 文字（1 ファイルの上限 ${FILE_LIMIT}）`);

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
    "Claude Code 向けの文書に問題があります。上限に当たったときは、足す前に削るか、規則を構造（型・lint・テスト・フック）に移してください。上限を上げるのは人の承認です（scripts/check-docs.mjs）。\n",
  );
  for (const p of problems) console.error(`  ${p}`);
  process.exit(1);
}

// Claude Code 向けの文書（CLAUDE.md と .claude/ の Markdown）と、人と Claude Code の両方が読む文書（kit.config.json の
// docs.shared。README.md と docs/ など）が膨らまず、古くならないように確かめる（検査 commands.check の一部）。
// - 文字数の上限（Claude Code 向けは合計と 1 ファイル。docs.shared は 1 ファイル）
// - 文書に書いたリポジトリのパスが実在すること
// - スキルとエージェントの frontmatter（name がファイルの名前と同じ、description がある）
// - kit.config.json の docs.rules・docs.devProcess が実在すること
// 上限を上げるにはこのファイルを編集し、PR の説明に理由を書く（審査で見る）。
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
// パスは OS によらず / でつなぐ（Windows の readdirSync は \ でつなぐので直す。git ls-files とそろえる）
import { posix } from "node:path";
import { loadConfig } from "./load-config.mjs";

const { basename, dirname, join } = posix;
/** readdirSync（recursive）の結果を / でつなぐ */
const slash = (f) => f.replaceAll("\\", "/");

const config = loadConfig();

// 2026-12-12 に書き直したときの量（合計 11,723、最大は CLAUDE.md の 2,720）に、約 1 割の余裕を足した値（13,000）。
// #121 で /issue-loop（人が打ったときだけ読まれる）を足すために、範囲外の問題の起票の手順を docs/dev-process.md に移して
// 削った後の量（13,754）に合わせて上げた
const TOTAL_LIMIT = 14000;
const FILE_LIMIT = 3000;
// docs.shared の 1 ファイルの上限。1 回の Read で読める量（約 25,000 トークン）に収める
const SHARED_FILE_LIMIT = 20000;

// パスとして確かめる語: git が管理しているファイルの直下のディレクトリで始まるものと、ディレクトリの付かないファイル名
// （手元にだけあるディレクトリ（.wrangler など）は数えない。手元と CI で結果が変わらないように）
const TOP_DIRS = [
  ...new Set(
    execFileSync("git", ["ls-files"], { encoding: "utf8" })
      .split("\n")
      .filter((f) => f.includes("/"))
      .map((f) => f.slice(0, f.indexOf("/"))),
  ),
];
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const PATH = new RegExp(
  `^(?:(?:${TOP_DIRS.map(escape).join("|")})\\/[\\w./-]+|[\\w.-]+\\.(?:md|json|jsonc|yaml|yml)|\\.nvmrc)$`,
);
// <番号>・*.client.js などの書き方の見本は、実在するファイルではないので確かめない
const PLACEHOLDER = /[<>*…{}$]/;

// 読むのは Claude Code が読み込む 3 つのディレクトリだけ（.claude/worktrees/ などのリポジトリの写しは数えない）
const DIRS = [".claude/agents", ".claude/rules", ".claude/skills"];
const docs = [
  "CLAUDE.md",
  ...DIRS.flatMap((dir) =>
    readdirSync(dir, { recursive: true, encoding: "utf8" })
      .filter((f) => f.endsWith(".md"))
      .map((f) => join(dir, slash(f))),
  ),
].sort((a, b) => a.localeCompare(b));
// 人と Claude Code の両方が読む文書（ディレクトリは、その下の Markdown）。合計の上限には数えない（毎回は読み込まれないため）
const shared = config.docs.shared.flatMap((entry) => {
  if (!existsSync(entry)) return [];
  if (!statSync(entry).isDirectory()) return [entry];
  return readdirSync(entry, { recursive: true, encoding: "utf8" })
    .filter((f) => f.endsWith(".md"))
    .map((f) => join(entry, slash(f)));
});

const problems = [];
let total = 0;

// パスが実在するかは git から見て決める（手元にだけあるファイルで、手元と CI の結果が変わらないように）。
// git が管理しているか、まだ足していないだけのファイルとその親のディレクトリは実在する。.gitignore で外したパス
// （手元の設定など）は、手元に無くても文書に書いてよい
const KNOWN = new Set(
  execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard"], { encoding: "utf8" })
    .split("\n")
    .filter(Boolean)
    .flatMap((f) => f.split("/").map((_, i, parts) => parts.slice(0, i + 1).join("/"))),
);
const ignored = (p) => spawnSync("git", ["check-ignore", "-q", "--no-index", p]).status === 0;
const known = (p) => {
  const path = posix.normalize(p).replace(/\/$/, "");
  return KNOWN.has(path) || ignored(path);
};

/** 文書に書いたパス（`…` の中）が実在するか */
const checkPaths = (file, text) =>
  text.split("\n").forEach((line, i) => {
    for (const [, span] of line.matchAll(/`([^`]+)`/g)) {
      for (const word of span.split(/\s+/)) {
        const path = word.replace(/[),.:;]+$/, "");
        if (!PATH.test(path) || PLACEHOLDER.test(path)) continue;
        // リポジトリの直下からのパスか、その文書と同じディレクトリのファイル（スキルの中の補助のファイルなど）
        if (!known(path) && !known(join(dirname(file), path))) {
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

for (const [key, file] of [
  ["docs.rules", config.docs.rules],
  ["docs.devProcess", config.docs.devProcess],
]) {
  if (!existsSync(file)) problems.push(`kit.config.json の ${key}（${file}）がありません`);
}

if (problems.length) {
  console.error(
    "Claude Code 向けの文書に問題があります。上限に当たったときは、足す前に削るか、規則を構造（型・lint・テスト・フック）に移してください。上限を上げるときは、PR の説明に理由を書いてください（kit/check-docs.mjs）。\n",
  );
  for (const p of problems) console.error(`  ${p}`);
  process.exit(1);
}

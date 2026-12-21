// AI エージェント向けの文書（AGENTS.md と、.agents/skills/・.claude/ の Markdown）と、人と AI エージェントの両方が読む文書（kit.config.json の
// docs.shared。README.md と docs/ など）が膨らまず、古くならないように確かめる（検査 commands.check の一部）。
// - 指示は AGENTS.md の 1 つだけ（Codex・Copilot は AGENTS.md を読む。Claude Code は CLAUDE.md・.claude/CLAUDE.md・
//   CLAUDE.local.md のどれかがあると AGENTS.md を読まないので、それらを置かない）
// - 文字数の上限（AI エージェント向けは合計と 1 ファイル。docs.shared は 1 ファイル）
// - 文書に書いたリポジトリのパスが実在すること
// - AGENTS.md とスキルに、Claude Code にしか無い道具の名前が無いこと（どのエージェントでも同じ手順で動くように。#291）
// - スキルとエージェントの frontmatter（name がファイルの名前と同じ、description がある）
// - kit.config.json の docs.rules・docs.devProcess・docs.dependencyReview（書いたとき）が実在すること
// 上限を上げるにはこのファイルを編集し、PR の説明に理由を書く（審査で見る）。
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
// パスは OS によらず / でつなぐ（git ls-files とそろえる）
import { posix } from "node:path";
import { agentDocs, sharedDocs } from "./docs.mjs";
import { loadConfig } from "./load-config.mjs";

const { basename, dirname, join } = posix;

const config = loadConfig();

// 2026-12-12 に書き直したときの量（合計 11,723、最大は CLAUDE.md の 2,720）に、約 1 割の余裕を足した値（13,000）。
// #126 で振り返りのスキル（今の /process-review）、#121 で /issue-loop（どちらも人が打ったときだけ読まれる）を足すために、
// /issue-run と /pr-merge の説明の重なりを削り（#126）、範囲外の問題の起票の手順を docs/dev-process.md に移した（#121）後の量
// （14,261）に合わせて上げた。#170 で、組み込みの /security-review に任せていた観点を審査役（security-reviewer。審査のときだけ
// 読まれる）として持つ分（約 950）を上げた。#185 で、人向けの解説のスキル（流れの最後にだけ読まれる）の分（約 700）を上げた。
// #290 で、数えていなかった AGENTS.md（Codex 向けの 765 字）を CLAUDE.md（2,318 字）とまとめて 1 つ（2,675 字）にし、数えるように
// した。毎回読まれる量は減ったが、数える量が増えた分（約 250）を上げた。#293 で、/pr-merge に、読み取りだけのサブエージェントを
// 持たない CLI（Codex）で審査役を動かす分け方を足した分（約 100）を、合計と 1 ファイル（/pr-merge が 3,059 字）の両方で上げた
// （字数を空けるために削った箇所は、審査で Issue に無い変更として止められたので戻した。2026-12-19 に人が決めた）。#309 で、
// /issue-loop をどの CLI でも逐次で動かせるようにし、並列の手順（対応する CLI でだけ読む parallel.md）を本体から分けた分（約 260）を上げた。
// #329 で、移植先のエージェントが辿る入口（AGENTS.md から移植の手順）と、更新の後の振り返りで kit から外したものを見直す
// 手順（/process-review）を足した分（約 140）を上げた。#366 で、人に聞く点の一覧を閉じ、ルールを変えてよい条件を足した分（約 30）を
// 上げた（字数を空けるために削った箇所は、審査で Issue に無い変更として止められたので戻した。2026-12-21 に人が決めた）。
// #376 で、セキュリティの審査役にファイル数を検索の道具で数えさせる指示を足した分（約 30）を上げた。
// #368 で、/issue-run が要件として読むコメントを、書き手（リポジトリに書き込める人）で絞るコマンドにした分（約 120）を上げた
const TOTAL_LIMIT = 17160;
const FILE_LIMIT = 3100;
// docs.shared の 1 ファイルの上限。1 回の Read で読める量（約 25,000 トークン）に収める
const SHARED_FILE_LIMIT = 20000;

// パスとして確かめる語: git が管理しているファイルの直下のディレクトリで始まるものと、ディレクトリの付かないファイル名
// （手元にだけあるディレクトリ（ビルドの出力など）は数えない。手元と CI で結果が変わらないように）。
// git がまだ何も管理していない（書き出した直後のリポジトリなど）ときは、ディレクトリで始まる語を確かめない
const TOP_DIRS = [
  ...new Set(
    execFileSync("git", ["ls-files"], { encoding: "utf8" })
      .split("\n")
      .filter((f) => f.includes("/"))
      .map((f) => f.slice(0, f.indexOf("/"))),
  ),
];
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const IN_DIR = TOP_DIRS.length ? `(?:${TOP_DIRS.map(escape).join("|")})\\/[\\w./-]+|` : "";
const PATH = new RegExp(`^(?:${IN_DIR}[\\w.-]+\\.(?:md|json|jsonc|yaml|yml)|\\.nvmrc)$`);
// <番号>・*.client.js などの書き方の見本は、実在するファイルではないので確かめない
const PLACEHOLDER = /[<>*…{}$]/;

// Claude Code にしか無い道具の名前。どのエージェントでも分かる書き方（人に選択肢で聞く、裏で実行する、など）にする。
// /code-review は Claude Code の組み込みの審査（CLI ごとの代わりは docs/dev-process.md の「審査の動かし方」。#293）。
// /issue-loop の並列の手順（parallel.md）は、対応する CLI（Claude Code の Agent か Orca）でだけ読むので除く（本体の SKILL.md は
// どの CLI でも逐次で動かすので確かめる。#309）
const CLAUDE_ONLY_TOOLS = /\b(AskUserQuestion|run_in_background|subagent_type)\b|(\/code-review)\b/;
const PARALLEL_ONLY = ".agents/skills/issue-loop/parallel.md";
const neutral = (file) => file === "AGENTS.md" || (file.startsWith(".agents/skills/") && file !== PARALLEL_ONLY);

// どの文書を数えるかは kit/docs.mjs
const docs = agentDocs();
// 人と AI エージェントの両方が読む文書は、合計の上限には数えない（毎回は読み込まれないため）
const shared = sharedDocs(config.docs.shared);

const problems = [];
let total = 0;

// CLAUDE.local.md は git に入れない手元のファイルなので、git ではなく手元にあるかで見る
for (const file of ["CLAUDE.md", ".claude/CLAUDE.md", "CLAUDE.local.md"]) {
  if (existsSync(file)) {
    problems.push(`${file}: あると Claude Code が AGENTS.md を読みません。中身を AGENTS.md に移して消してください`);
  }
}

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
  if (neutral(file)) {
    text.split("\n").forEach((line, i) => {
      const match = CLAUDE_ONLY_TOOLS.exec(line);
      const tool = match?.[1] ?? match?.[2];
      if (tool)
        problems.push(
          `${file}:${i + 1}: Claude Code にしか無い道具の名前（${tool}）があります。どのエージェントでも分かる書き方にしてください`,
        );
    });
  }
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
// スキルとエージェントのディレクトリは、選んだプリセットによっては無い（検査だけの書き出し先など）
const entries = (dir) => (existsSync(dir) ? readdirSync(dir) : []);
const named = [
  ...entries(".agents/skills").map((d) => [join(".agents/skills", d, "SKILL.md"), d]),
  ...entries(".claude/agents")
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
  ["docs.dependencyReview", config.docs.dependencyReview],
]) {
  if (file !== undefined && !existsSync(file)) problems.push(`kit.config.json の ${key}（${file}）がありません`);
}

if (problems.length) {
  console.error(
    "AI エージェント向けの文書に問題があります。上限に当たったときは、足す前に削るか、規則を構造（型・lint・テスト・フック）に移してください。上限を上げるときは、PR の説明に理由を書いてください（kit/check-docs.mjs）。\n",
  );
  for (const p of problems) console.error(`  ${p}`);
  process.exit(1);
}

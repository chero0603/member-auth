// 文書の一覧と文字数。kit/check-docs.mjs が上限を検査する。ほかに数えるものも、ここの一覧を使う。
// パスは OS によらず / でつなぐ（Windows の readdirSync は \ でつなぐので直す。git ls-files とそろえる）
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { posix } from "node:path";

/** dir の下の Markdown（/ でつないだパス） */
const markdown = (dir) =>
  readdirSync(dir, { recursive: true, encoding: "utf8" })
    .filter((f) => f.endsWith(".md"))
    .map((f) => posix.join(dir, f.replaceAll("\\", "/")));

// 読むのは AI エージェントが読み込む 3 つのディレクトリだけ（.claude/worktrees/ などのリポジトリの写しは数えない）。スキルは本体の
// .agents/skills を数える（.claude/skills はそこを指すリンクなので数えない）
const AGENT_DIRS = [".agents/skills", ".claude/agents", ".claude/rules"];

/** AI エージェント向けの文書（AGENTS.md と、AI エージェントが読み込むディレクトリの Markdown。無いものは飛ばす） */
export const agentDocs = () =>
  ["AGENTS.md", ...AGENT_DIRS.filter((dir) => existsSync(dir)).flatMap(markdown)]
    .filter((file) => existsSync(file))
    .sort((a, b) => a.localeCompare(b));

/** 人と AI エージェントの両方が読む文書（kit.config.json の docs.shared。ディレクトリは、その下の Markdown。無いものは飛ばす） */
export const sharedDocs = (entries) =>
  entries.flatMap((entry) => {
    if (!existsSync(entry)) return [];
    return statSync(entry).isDirectory() ? markdown(entry) : [entry];
  });

/** 文書の文字数（コードポイントの数） */
export const charCount = (file) => [...readFileSync(file, "utf8")].length;

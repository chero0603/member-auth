// 文書の一覧と文字数。kit/check-docs.mjs が上限を検査し、kit/metrics.mjs が数を出す（どちらも同じ文書を数えるように、ここだけで決める）。
// パスは OS によらず / でつなぐ（Windows の readdirSync は \ でつなぐので直す。git ls-files とそろえる）
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { posix } from "node:path";

/** dir の下の Markdown（/ でつないだパス） */
const markdown = (dir) =>
  readdirSync(dir, { recursive: true, encoding: "utf8" })
    .filter((f) => f.endsWith(".md"))
    .map((f) => posix.join(dir, f.replaceAll("\\", "/")));

// 読むのは Claude Code が読み込む 3 つのディレクトリだけ（.claude/worktrees/ などのリポジトリの写しは数えない）
const CLAUDE_DIRS = [".claude/agents", ".claude/rules", ".claude/skills"];

/** Claude Code 向けの文書（CLAUDE.md と、Claude Code が読み込むディレクトリの Markdown。無いものは飛ばす） */
export const claudeDocs = () =>
  ["CLAUDE.md", ...CLAUDE_DIRS.filter((dir) => existsSync(dir)).flatMap(markdown)]
    .filter((file) => existsSync(file))
    .sort((a, b) => a.localeCompare(b));

/** 人と Claude Code の両方が読む文書（kit.config.json の docs.shared。ディレクトリは、その下の Markdown。無いものは飛ばす） */
export const sharedDocs = (entries) =>
  entries.flatMap((entry) => {
    if (!existsSync(entry)) return [];
    return statSync(entry).isDirectory() ? markdown(entry) : [entry];
  });

/** 文書の文字数（コードポイントの数） */
export const charCount = (file) => [...readFileSync(file, "utf8")].length;

// Claude Code と Codex の PreToolUse。合否の検査はフックに依存しない kit/merge.mjs で行う。
import { readFileSync } from "node:fs";
const block = (reason) => {
  console.error(reason);
  process.exit(2);
};
process.on("uncaughtException", (e) => block(`関門を実行できません（${e.message}）。`));
const { tool_input: input, tool_name: tool = "" } = JSON.parse(readFileSync(0, "utf8"));
const guide = "直接マージはできません。審査と検査後に node kit/merge.mjs <PR 番号> <審査した SHA> を使ってください。";
if (/^mcp__.*github/i.test(tool)) {
  if (/merge|create_commit_status|update_ref/i.test(tool)) block(guide);
  process.exit(0);
}
// matcher の外から届いたほかのツール（TaskStop など）は見ない。シェルのツールでコマンドが読めなければ止める
if (tool && tool !== "Bash") process.exit(0);
const command = input?.command;
if (typeof command !== "string") block("コマンドを確認できません。");
const plain = command.replace(/["'\\]/g, "");
// gh pr -R o/r merge のように、pr と merge のあいだにフラグがある書き方も止める
if (/\bpr(?:\s+-[^\s;&|]*(?:\s+[^-\s;&|][^\s;&|]*)?)*\s+merge\b/.test(plain)) block(guide);
if (/\bgh\s+api\b|api\.github\.com/.test(plain)) {
  const { ghApiBlocker } = await import("../../kit/gate.ts");
  const reason = ghApiBlocker(command);
  if (reason) block(reason);
}
if (
  /\bgit\b[^;&|\n]*\bpush\b[^;&|\n]*(?:\s|:)(?:refs\/heads\/)?main(?:\s|$|[;|&])|--no-verify|\bcore\.hooksPath\s*=/i.test(
    plain,
  )
)
  block("main への直接 push やフックの迂回はできません。");
// Codex でも Claude Code の Bash 拒否規則を照合する（このプロジェクトの * 形式）。
const settings = JSON.parse(readFileSync(new URL("../settings.json", import.meta.url), "utf8"));
for (const rule of settings.permissions.deny ?? []) {
  if (!rule.startsWith("Bash(") || !rule.endsWith(")")) continue;
  const pattern = rule
    .slice(5, -1)
    .split("*")
    .map((part) => RegExp.escape(part))
    .join(".*");
  if (new RegExp(`(?:^|[;&|\\n]\\s*)${pattern}(?:$|[;&|\\n])`).test(plain)) block(`実行できません（${rule}）。`);
}

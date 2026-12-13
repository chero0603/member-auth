// PostToolUse（Edit・Write）: 編集したファイルを整形する（kit.config.json の commands.format と formatExtensions）。
// 失敗しても作業は止めない
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { relative } from "node:path";
import { loadConfig } from "../../kit/load-config.mjs";

const root = process.env.CLAUDE_PROJECT_DIR ?? process.cwd();
const input = JSON.parse(readFileSync(0, "utf8"));
const file = input.tool_input?.file_path;
if (typeof file !== "string") process.exit(0);
const rel = relative(root, file);
if (rel.startsWith("..")) process.exit(0);
let config;
try {
  config = loadConfig(root);
} catch {
  process.exit(0);
}
if (!config.formatExtensions.some((ext) => rel.endsWith(ext))) process.exit(0);

// commands.format は空白で区切ったコマンド（引用符は使わない）。シェルを通さず、最後にファイルの名前を足して実行する
const [command, ...args] = config.commands.format.split(/\s+/).filter(Boolean);
spawnSync(command, [...args, rel], { cwd: root, stdio: "ignore" });

// PostToolUse（Edit・Write と、Codex の apply_patch）: 編集したファイルを整形する（kit.config.json の commands.format と
// formatExtensions）。失敗しても作業は止めない
import { spawnSync } from "node:child_process";
import { isAbsolute, relative, resolve } from "node:path";
import { loadConfig } from "../../kit/load-config.mjs";
import { readInput, toolFiles } from "./agent-io.mjs";

const root = process.env.CLAUDE_PROJECT_DIR ?? process.cwd();
let input;
let config;
try {
  input = readInput();
  config = loadConfig(root);
} catch {
  process.exit(0);
}
const cwd = typeof input.cwd === "string" ? input.cwd : root;
const files = (toolFiles(input) ?? [])
  .map((file) => relative(root, resolve(cwd, file)))
  .filter((rel) => !rel.startsWith("..") && !isAbsolute(rel))
  .filter((rel) => config.formatExtensions.some((ext) => rel.endsWith(ext)));
if (!files.length) process.exit(0);

// commands.format は空白で区切ったコマンド（引用符は使わない）。シェルを通さず、最後にファイルの名前を足して実行する
const [command, ...args] = config.commands.format.split(/\s+/).filter(Boolean);
spawnSync(command, [...args, ...files], { cwd: root, stdio: "ignore" });

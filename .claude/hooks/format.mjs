// PostToolUse（Edit・Write）: 編集したファイルを Biome で整形する。失敗しても作業は止めない
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, relative } from "node:path";

const root = process.env.CLAUDE_PROJECT_DIR ?? process.cwd();
const input = JSON.parse(readFileSync(0, "utf8"));
const file = input.tool_input?.file_path;
if (typeof file !== "string" || !/\.(?:[cm]?[jt]s|jsonc?|css)$/.test(file)) process.exit(0);
const rel = relative(root, file);
if (rel.startsWith("..")) process.exit(0);

spawnSync(join(root, "node_modules/.bin/biome"), ["format", "--write", "--no-errors-on-unmatched", rel], {
  cwd: root,
  stdio: "ignore",
});

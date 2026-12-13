// Stop: 変更が残っているときに検査（kit.config.json の commands.check）を実行し、失敗したら作業を続けさせる（終了コード 2）。
// 直せないまま止まり続けないよう、同じセッションで続けて止めるのは 3 回まで。
import { spawnSync } from "node:child_process";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { loadConfig } from "../../kit/load-config.mjs";

const MAX_BLOCKS = 3;
const root = process.env.CLAUDE_PROJECT_DIR ?? process.cwd();
const input = JSON.parse(readFileSync(0, "utf8"));
const counter = join(tmpdir(), `kit-stop-${String(input.session_id ?? "unknown").replace(/[^\w-]/g, "")}`);
const { check: CHECK } = loadConfig(root).commands;

const changed = spawnSync("git", ["status", "--porcelain"], { cwd: root, encoding: "utf8" }).stdout.trim();
if (!changed) process.exit(0);

// commands.check はリポジトリに書いた値なのでシェルで実行する
const check = spawnSync(CHECK, {
  cwd: root,
  encoding: "utf8",
  env: { ...process.env, NO_COLOR: "1" },
  shell: true,
});
if (check.status === 0) {
  rmSync(counter, { force: true });
  process.exit(0);
}

let blocks = 0;
try {
  blocks = input.stop_hook_active ? Number(readFileSync(counter, "utf8")) || 0 : 0;
} catch {}
if (blocks >= MAX_BLOCKS) {
  rmSync(counter, { force: true });
  console.log(JSON.stringify({ systemMessage: `${CHECK} が ${MAX_BLOCKS} 回続けて失敗したまま終わりました。` }));
  process.exit(0);
}
writeFileSync(counter, String(blocks + 1));

const output = stripVTControlCharacters(`${check.stdout}\n${check.stderr}`).trim().split("\n").slice(-60).join("\n");
console.error(
  `${CHECK} が失敗しています。原因を直してから終えてください（抑止コメントや as で黙らせない）。直せない理由があるときは、それを説明して終えてください。\n\n${output}`,
);
process.exit(2);

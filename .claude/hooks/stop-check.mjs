// Stop: 変更が残っているときに npm run check を実行し、失敗したら作業を続けさせる（終了コード 2）。
// 直せないまま止まり続けないよう、同じセッションで続けて止めるのは 3 回まで。
import { spawnSync } from "node:child_process";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";

const MAX_BLOCKS = 3;
const root = process.env.CLAUDE_PROJECT_DIR ?? process.cwd();
const input = JSON.parse(readFileSync(0, "utf8"));
const counter = join(tmpdir(), `member-auth-stop-${String(input.session_id ?? "unknown").replace(/[^\w-]/g, "")}`);

const changed = spawnSync("git", ["status", "--porcelain"], { cwd: root, encoding: "utf8" }).stdout.trim();
if (!changed) process.exit(0);

const check = spawnSync("npm", ["run", "-s", "check"], {
  cwd: root,
  encoding: "utf8",
  env: { ...process.env, NO_COLOR: "1" },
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
  console.log(JSON.stringify({ systemMessage: `npm run check が ${MAX_BLOCKS} 回続けて失敗したまま終わりました。` }));
  process.exit(0);
}
writeFileSync(counter, String(blocks + 1));

const output = stripVTControlCharacters(`${check.stdout}\n${check.stderr}`).trim().split("\n").slice(-60).join("\n");
console.error(
  `npm run check が失敗しています。原因を直してから終えてください（抑止コメントや as で黙らせない）。直せない理由があるときは、それを説明して終えてください。\n\n${output}`,
);
process.exit(2);

// Claude Code のステータス行（.claude/statusline.mjs）が、Claude Code の渡す入力から、モデル・effort・経過時間・使ったトークン・
// 利用率を 1 行で出すか。Mac でも動くよう、node だけで動かす（GNU の date や jq に頼らない）
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { stripVTControlCharacters } from "node:util";

const SCRIPT = fileURLToPath(new URL("../.claude/statusline.mjs", import.meta.url));

/** ステータス行を、色を除いて返す */
const statusLine = (input: unknown) => {
  const r = spawnSync("node", [SCRIPT], { input: JSON.stringify(input), encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  return stripVTControlCharacters(r.stdout);
};

test("モデル・effort・セッションの経過時間・使ったトークン・5 時間と 7 日の利用率と残り時間を、| で区切って出す", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "statusline-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const now = Date.now();
  const seconds = (h: number, m: number, s = 30) => (h * 3600 + m * 60 + s) * 1000;
  // 先頭の行は時刻を持たない（Claude Code の記録の先頭のメタ情報の行）。最初に時刻を持つ行からの経過時間を出す
  const transcript = join(dir, "session.jsonl");
  writeFileSync(
    transcript,
    [
      JSON.stringify({ type: "mode", mode: "default" }),
      JSON.stringify({ type: "user", timestamp: new Date(now - seconds(1, 5)).toISOString() }),
      JSON.stringify({ type: "assistant", timestamp: new Date(now - seconds(0, 1)).toISOString() }),
    ].join("\n"),
  );
  const line = statusLine({
    model: { display_name: "Opus 5.5" },
    effort: { level: "high" },
    transcript_path: transcript,
    context_window: {
      total_input_tokens: 12_000,
      total_output_tokens: 3_400,
      context_window_size: 200_000,
      used_percentage: 7.7,
    },
    rate_limits: {
      five_hour: { used_percentage: 42.3, resets_at: (now + seconds(2, 10)) / 1000 },
      seven_day: { used_percentage: 7.6, resets_at: Math.floor((now + seconds(3 * 24 + 4, 5)) / 1000) },
    },
  });
  assert.equal(line, "Opus 5.5 | effort:high | session:1h05m | tok:15.4k/200.0k(8%) | 5h:42%(2h10m) | 7d:8%(3d04h05m)");
});

test("入力に無いものは出さない（記録のファイルが無くても止まらない。7 日の残りが 1 日未満なら日を省く）", () => {
  assert.equal(
    statusLine({ model: { display_name: "Opus 5.5" }, transcript_path: "/nonexistent/x.jsonl" }),
    "Opus 5.5",
  );
  const soon = (Date.now() + 2 * 3600_000 + 30_000) / 1000;
  assert.equal(
    statusLine({ rate_limits: { seven_day: { used_percentage: 99.5, resets_at: soon } } }),
    "7d:100%(2h00m)",
  );
});

test("入力が読めなくても、何も出さずに 0 で終える（ステータス行が壊れて画面に誤りを出さない）", () => {
  const r = spawnSync("node", [SCRIPT], { input: "読めない", encoding: "utf8" });
  assert.equal(r.status, 0);
  assert.equal(r.stdout, "");
});

test(".claude/settings.json の statusLine が、このスクリプトを node で動かす", () => {
  const settings: unknown = JSON.parse(readFileSync(new URL("../.claude/settings.json", import.meta.url), "utf8"));
  assert.ok(typeof settings === "object" && settings !== null && "statusLine" in settings);
  const line = settings.statusLine;
  assert.ok(typeof line === "object" && line !== null && "type" in line && "command" in line);
  assert.equal(line.type, "command");
  assert.match(String(line.command), /^node "[^"]*\/\.claude\/statusline\.mjs"$/);
});

// Claude Code のステータス行（.claude/settings.json の statusLine）: モデル / effort / セッションの経過時間 / 使ったトークン /
// サブスクリプションの 5 時間・7 日の利用率と残り時間。どのマシンでも同じに出るよう、node だけで動かす（GNU の date や jq に
// 頼らない）。入力が読めなければ何も出さない
import { closeSync, openSync, readFileSync, readSync } from "node:fs";

/** 記録の先頭から読む量（最初の時刻はすぐ先にあるので、大きな記録を全部は読まない） */
const HEAD_BYTES = 256 * 1024;

let input;
try {
  input = JSON.parse(readFileSync(0, "utf8"));
} catch {
  process.exit(0);
}
const now = Date.now() / 1000;
const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);
const pad = (n) => String(n).padStart(2, "0");
/** 秒を 1h05m の形に（days なら 1 日以上は 3d04h05m） */
const duration = (seconds, days = false) => {
  const s = Math.max(0, Math.floor(seconds));
  const d = days ? Math.floor(s / 86400) : 0;
  const h = Math.floor((s - d * 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  return d > 0 ? `${d}d${pad(h)}h${pad(m)}m` : `${h}h${pad(m)}m`;
};
/** 1.5k・2.0M の形に */
const tokens = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));

/** 記録（transcript）で最初に時刻を持つ行の時刻（秒）。先頭の行はメタ情報で時刻を持たない */
const startedAt = (path) => {
  if (typeof path !== "string") return null;
  try {
    const fd = openSync(path, "r");
    const buffer = Buffer.alloc(HEAD_BYTES);
    const size = readSync(fd, buffer, 0, HEAD_BYTES, 0);
    closeSync(fd);
    const stamp = /"timestamp":"([^"]+)"/.exec(buffer.toString("utf8", 0, size))?.[1];
    const ms = stamp ? Date.parse(stamp) : Number.NaN;
    return Number.isNaN(ms) ? null : ms / 1000;
  } catch {
    return null;
  }
};

const color = {
  model: "\x1b[1;96m",
  effort: "\x1b[1;93m",
  session: "\x1b[1;92m",
  tokens: "\x1b[1;91m",
  five: "\x1b[1;95m",
  week: "\x1b[1;94m",
};
const reset = "\x1b[0m";
const parts = [];
const add = (kind, text) => parts.push(`${color[kind]}${text}${reset}`);

const model = input?.model?.display_name;
if (typeof model === "string" && model) add("model", model);
const effort = input?.effort?.level;
if (typeof effort === "string" && effort) add("effort", `effort:${effort}`);
const started = startedAt(input?.transcript_path);
if (started !== null) add("session", `session:${duration(now - started)}`);

const ctx = input?.context_window ?? {};
const used = num(ctx.total_input_tokens) !== null && num(ctx.total_output_tokens) !== null;
if (used) {
  let text = tokens(ctx.total_input_tokens + ctx.total_output_tokens);
  if (num(ctx.context_window_size) !== null) text += `/${tokens(ctx.context_window_size)}`;
  if (num(ctx.used_percentage) !== null) text += `(${Math.round(ctx.used_percentage)}%)`;
  add("tokens", `tok:${text}`);
}

for (const [kind, key, label, days] of [
  ["five", "five_hour", "5h", false],
  ["week", "seven_day", "7d", true],
]) {
  const limit = input?.rate_limits?.[key] ?? {};
  if (num(limit.used_percentage) === null) continue;
  let text = `${label}:${Math.round(limit.used_percentage)}%`;
  if (num(limit.resets_at) !== null) text += `(${duration(limit.resets_at - now, days)})`;
  add(kind, text);
}

process.stdout.write(parts.join(`\x1b[90m | ${reset}`));

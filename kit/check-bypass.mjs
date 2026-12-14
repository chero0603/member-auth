// チェックを迂回する書き方がないか確かめる（検査 commands.check の一部）。
// lint・型検査の抑止コメントと、テストの絞り込み・飛ばし（kit.config.json の bypass.patterns）を見つけたら失敗する。
// oxlint には抑止コメントそのものを禁じるルールがないため、ここで禁じる。
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { loadConfig } from "./load-config.mjs";

// 止める書き方と、調べるファイルの拡張子は kit.config.json の bypass から読む（言語ごとに替える）
const { extensions, patterns } = loadConfig().bypass;
const RULES = patterns.map(({ pattern, why }) => ({
  inLine: new RegExp(pattern),
  acrossLines: new RegExp(pattern, "gm"),
  why,
}));

/**
 * 書き方が当たる行の番号（0 始まり）。まず 1 行ずつ照らし、整形が改行した形（{ の次の行に書いたオプションなど）は 1 行ずつでは
 * 見つからないので、ファイル全体にも照らして、改行をまたいで当たったものを足す。またいだものは、{ だけの行ではなく、
 * 当たった中で最初に字か数字がある行を指す
 */
function hitLines({ inLine, acrossLines }, text, lines) {
  const hits = new Set(lines.flatMap((line, i) => (inLine.test(line) ? [i] : [])));
  for (const { 0: hit, index } of text.matchAll(acrossLines)) {
    if (!hit.trim().includes("\n")) continue;
    const word = Math.max(hit.search(/[\p{L}\p{N}]/u), 0);
    hits.add(text.slice(0, index + word).split("\n").length - 1);
  }
  return hits;
}

const files = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard"], { encoding: "utf8" })
  .split("\n")
  .filter((f) => extensions.some((ext) => f.endsWith(ext)));

const found = [];
for (const file of files) {
  let text;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    continue; // 削除済みでまだコミットしていないファイル
  }
  const lines = text.split("\n");
  const hits = RULES.map((rule) => ({ why: rule.why, at: hitLines(rule, text, lines) }));
  lines.forEach((line, i) => {
    for (const { why, at } of hits) {
      if (at.has(i)) found.push(`${file}:${i + 1}: ${why}: ${line.trim()}`);
    }
  });
}

if (found.length) {
  console.error(
    "チェックを迂回する書き方があります。抑止せずに原因を直してください（直せない理由があれば Issue にする）。\n",
  );
  for (const f of found) console.error(`  ${f}`);
  process.exit(1);
}

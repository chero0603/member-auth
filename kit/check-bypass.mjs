// チェックを迂回する書き方がないか確かめる（検査 commands.check の一部）。
// lint・型検査の抑止コメントと、テストの絞り込み・飛ばし（kit.config.json の bypass.patterns）を見つけたら失敗する。
// oxlint には抑止コメントそのものを禁じるルールがないため、ここで禁じる。
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { loadConfig } from "./load-config.mjs";

// 止める書き方と、調べるファイルの拡張子は kit.config.json の bypass から読む（言語ごとに替える）
const { extensions, patterns } = loadConfig().bypass;
const RULES = patterns.map(({ pattern, why }) => ({ re: new RegExp(pattern), why }));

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
  text.split("\n").forEach((line, i) => {
    for (const { re, why } of RULES) {
      if (re.test(line)) found.push(`${file}:${i + 1}: ${why}: ${line.trim()}`);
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

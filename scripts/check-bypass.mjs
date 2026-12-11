// チェックを迂回する書き方がないか確かめる（npm run check の一部）。
// lint・型検査の抑止コメントと、テストの絞り込み・飛ばしを見つけたら失敗する。
// oxlint には抑止コメントそのものを禁じるルールがないため、ここで禁じる。
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";

const SELF = "scripts/check-bypass.mjs";

const RULES = [
  { re: /\b(?:oxlint|eslint)-(?:disable|enable)\b/, why: "lint の抑止コメント" },
  { re: /\bbiome-ignore\b/, why: "整形の抑止コメント" },
  { re: /@ts-(?:ignore|expect-error|nocheck)\b/, why: "型検査の抑止コメント" },
  { re: /\b(?:test|it|describe|suite)\.(?:only|skip|todo)\s*\(/, why: "テストの絞り込み・飛ばし" },
  { re: /\{\s*(?:only|skip|todo)\s*:/, why: "テストの絞り込み・飛ばし（node:test のオプション）" },
];

const files = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard"], { encoding: "utf8" })
  .split("\n")
  .filter((f) => /\.(?:ts|js|mjs|cjs)$/.test(f) && f !== SELF);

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

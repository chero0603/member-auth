// kit/（言語を問わない開発の仕組み）は、Node の標準のモジュールと kit/ の中のファイルだけを読み込む。
// ほかのプロジェクトへ kit/ をそのまま写して動かせるように（npm の依存もアプリのコードも読まない）
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";

const dir = new URL("../kit/", import.meta.url);
const files = readdirSync(dir).filter((f) => /\.(?:mjs|ts|mts)$/.test(f));

/** import の書き方（from "…"・import("…")・import "…"）で読み込む先 */
const specifiers = (text: string) =>
  [...text.matchAll(/\bfrom\s+["']([^"']+)["']|\bimport\s*\(\s*["']([^"']+)["']|^\s*import\s+["']([^"']+)["']/gm)].map(
    (m) => m[1] ?? m[2] ?? m[3] ?? "",
  );

test("kit/ のファイルは、Node の標準のモジュール（node:）と kit/ の中のファイル（./）だけを読み込む", () => {
  assert.ok(files.length > 5, "kit/ のファイルが見つかる");
  for (const file of files) {
    for (const spec of specifiers(readFileSync(new URL(file, dir), "utf8"))) {
      assert.ok(spec.startsWith("node:") || /^\.\/[\w.-]+$/.test(spec), `${file} が ${spec} を読み込んでいる`);
    }
  }
});

test("読み込む先の見つけ方は、ほかの場所を読み込む書き方を見落とさない", () => {
  assert.deepEqual(
    specifiers(`import a from "zod";\nconst b = await import("../src/app.ts");\nimport "./side.mjs";\n`),
    ["zod", "../src/app.ts", "./side.mjs"],
  );
});

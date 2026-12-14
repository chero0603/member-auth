// 書き出しの判定（kit/export.ts）のうち、ファイルを書かずに確かめられるもの。実際に書き出すテストは test/kit-export.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createdFiles,
  exportedFiles,
  exportedProject,
  issueTemplateProject,
  type Manifest,
  parseManifest,
  settingsFiles,
} from "../kit/export.ts";

test("kit/manifest.json の形の違いは、項目の名前と求める形で、すべて挙げる", () => {
  const parsed = parseManifest({
    core: { files: ["kit/", ""], settings: 1 },
    presets: { node: { files: [], create: { a: 1 }, settings: "" }, ok: { description: "よい", files: ["a"] } },
  });
  assert.deepEqual(parsed, {
    problems: [
      "core.files（1 つ以上のパスの配列）",
      "core.settings（ファイルのパス）",
      "presets.node.description（文字列）",
      "presets.node.files（1 つ以上のパスの配列）",
      "presets.node.create（パスから、元のファイルのパスか JSON の中身への対応）",
      "presets.node.settings（ファイルのパス）",
    ],
  });
  assert.deepEqual(parseManifest({ core: { files: ["a"] } }), {
    problems: ["presets（名前からプリセットへの対応）"],
  });
});

const manifest: Manifest = {
  core: { files: ["kit/", "docs/a.md"], create: { "a.json": {} }, settings: "core.json" },
  presets: { node: { description: "Node", files: ["biome.json"], create: {}, settings: "node.json" } },
};

test("ファイルの名前で書いた項目は、その名前で始まるほかのファイルには当たらない", () => {
  assert.deepEqual(exportedFiles(manifest, [], ["docs/a.md", "docs/a.md.bak", "kit/x.mjs"]), [
    "docs/a.md",
    "kit/x.mjs",
  ]);
});

test("manifest に無いプリセットの名前は、何も足さない（コピー先の .kit-version に、無くなったプリセットが残っているとき）", () => {
  assert.deepEqual(exportedFiles(manifest, ["gone"], ["docs/a.md", "biome.json"]), ["docs/a.md"]);
  assert.deepEqual(createdFiles(manifest, ["gone"]), { "a.json": {} });
  assert.deepEqual(settingsFiles(manifest, ["gone", "node"]), ["core.json", "node.json"]);
});

test("Issue のテンプレートの projects は、行の頭のものだけを書き換える", () => {
  const text = 'x-projects: 1\nprojects: ["me/2"]\n';
  assert.equal(issueTemplateProject(text, null), "x-projects: 1\n");
  assert.equal(exportedProject("x-projects: 1\n"), null);
});

test("コピー先のテンプレートの Project: 書き出しが書く形なら読み、ほかの形なら書き換えたものとみなす", () => {
  assert.deepEqual(exportedProject('name: a\nprojects: ["me/25"]\n'), { owner: "me", number: 25 });
  assert.deepEqual(exportedProject('projects: ["me/2"]  \n'), { owner: "me", number: 2 }, "行末の空白");
  for (const line of [
    'projects: ["me/2"] # 手で足した',
    'projects: ["me/2", "you/3"]',
    "projects: []",
    'projects: [] # projects: ["me/2"]',
  ]) {
    assert.equal(exportedProject(`${line}\n`), "edited", line);
  }
});

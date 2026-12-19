// 書き出しの判定（kit/export.ts）のうち、ファイルを書かずに確かめられるもの。実際に書き出すテストは test/kit-export.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createdFiles,
  createdPaths,
  exportedFiles,
  exportedProject,
  issueTemplateProject,
  type Manifest,
  missingRequires,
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
  const preset = (requires: unknown) => ({ description: "d", files: ["a"], requires });
  for (const requires of ["b", ["gone"], ["a"], [1]]) {
    assert.deepEqual(
      parseManifest({ core: { files: ["a"] }, presets: { a: preset(requires), b: preset([]) } }),
      { problems: ["presets.a.requires（ほかのプリセットの名前の配列）"] },
      JSON.stringify(requires),
    );
  }
});

test("with は、ほかの存在するプリセットの名前から 1 つ以上のパスへの対応だけを受け付け、相手も選んだときだけ写す", () => {
  const preset = (w: unknown) => ({ description: "d", files: ["a"], with: w });
  for (const w of [["x"], { gone: ["x"] }, { a: ["x"] }, { b: [] }, { b: "x" }]) {
    assert.deepEqual(
      parseManifest({ core: { files: ["k/"] }, presets: { a: preset(w), b: { description: "d", files: ["b"] } } }),
      { problems: ["presets.a.with（ほかのプリセットの名前から、1 つ以上のパスの配列への対応）"] },
      JSON.stringify(w),
    );
  }
  const parsed = parseManifest({
    core: { files: ["k/"] },
    presets: { a: preset({ b: ["k/both.yml"] }), b: { description: "d", files: ["b"] } },
  });
  assert.ok("manifest" in parsed);
  const files = ["a", "b", "k/both.yml", "k/x"];
  assert.deepEqual(exportedFiles(parsed.manifest, ["a"], files), ["a", "k/x"], "相手を選ばなければ中核にも入らない");
  assert.deepEqual(exportedFiles(parsed.manifest, ["a", "b"], files), files);
});

test("requires に書いたプリセットを一緒に選んでいないプリセットを挙げる", () => {
  const parsed = parseManifest({
    core: { files: ["a"] },
    presets: {
      base: { description: "b", files: ["b"] },
      other: { description: "o", files: ["o"] },
      extra: { description: "e", files: ["e"], requires: ["base", "other"] },
    },
  });
  assert.ok("manifest" in parsed, JSON.stringify(parsed));
  assert.deepEqual(missingRequires(parsed.manifest, ["extra"]), ["extra（base・other）"]);
  assert.deepEqual(missingRequires(parsed.manifest, ["extra", "base"]), ["extra（other）"]);
  assert.deepEqual(missingRequires(parsed.manifest, ["other", "extra", "base"]), []);
  assert.deepEqual(missingRequires(parsed.manifest, []), []);
});

test("無ければ作るファイルは、中核、選んだプリセット（manifest に書いた順）の順に重ねる（JSON は合わせ、ほかはファイルごと置き換える）", () => {
  const files: Record<string, string> = {
    "core.md": "# 中核\n",
    "gh.md": "# GitHub\n",
    "node.json": '{"commands":{"check":"npm test"},"list":["n"],"paths":["b/","c/"]}',
    "solo.json": '{ "keep":   "整形のまま" }\n',
  };
  const parsed = parseManifest({
    core: {
      files: ["a"],
      create: {
        "c.json": { commands: { install: "", check: "" }, list: ["c"], paths: ["a/", "b/"], items: [{ a: 1 }], v: 1 },
        "AGENTS.md": "core.md",
      },
    },
    presets: {
      gh: { description: "g", files: ["g"], create: { "c.json": { project: { owner: "" } }, "AGENTS.md": "gh.md" } },
      node: { description: "n", files: ["n"], create: { "c.json": "node.json", "solo.json": "solo.json" } },
    },
  });
  assert.ok("manifest" in parsed, JSON.stringify(parsed));
  const read = (file: string) => files[file] ?? null;
  const both = createdFiles(parsed.manifest, ["node", "gh"], read);
  assert.deepEqual(JSON.parse(both["c.json"] ?? ""), {
    commands: { install: "", check: "npm test" },
    list: ["c", "n"],
    paths: ["a/", "b/", "c/"],
    items: [{ a: 1 }],
    v: 1,
    project: { owner: "" },
  });
  assert.equal(both["AGENTS.md"], "# GitHub\n");
  assert.equal(both["solo.json"], files["solo.json"], "1 つだけのファイルは、そのファイルの中身のまま");
  assert.equal(createdFiles(parsed.manifest, [], read)["AGENTS.md"], "# 中核\n");
  // 置き換える値（文字列の配列でない配列を含む）
  const replaced = parseManifest({
    core: { files: ["a"], create: { "c.json": { items: [{ a: 1 }], v: [1], s: ["x"] } } },
    presets: { p: { description: "p", files: ["p"], create: { "c.json": { items: [{ b: 2 }], v: "x", s: [] } } } },
  });
  assert.ok("manifest" in replaced);
  assert.deepEqual(JSON.parse(createdFiles(replaced.manifest, ["p"], read)["c.json"] ?? ""), {
    items: [{ b: 2 }],
    v: "x",
    s: ["x"],
  });
  assert.deepEqual(
    createdFiles(parsed.manifest, ["node"], () => null),
    {
      "c.json": null,
      "AGENTS.md": null,
      "solo.json": null,
    },
  );
});

test("合わせた JSON は、整形（biome の既定）と同じ形で書く（幅に収まる配列は 1 行、オブジェクトは 1 項目ずつ）", () => {
  const long = Array.from({ length: 30 }, (_, i) => `path-${i}/`);
  const parsed = parseManifest({
    core: { files: ["a"], create: { "c.json": { a: { b: ["x", "y"], e: {}, l: [] } } } },
    presets: { p: { description: "p", files: ["p"], create: { "c.json": { long } } } },
  });
  assert.ok("manifest" in parsed);
  assert.equal(
    createdFiles(parsed.manifest, ["p"], () => null)["c.json"],
    `{\n  "a": {\n    "b": ["x", "y"],\n    "e": {},\n    "l": []\n  },\n  "long": [\n${long.map((p) => `    "${p}"`).join(",\n")}\n  ]\n}\n`,
  );
});

const manifest: Manifest = {
  core: { files: ["kit/", "docs/a.md"], create: { "a.json": {} }, settings: "core.json" },
  presets: {
    node: { description: "Node", files: ["biome.json"], create: {}, settings: "node.json", requires: [], with: {} },
  },
};

test("ファイルの名前で書いた項目は、その名前で始まるほかのファイルには当たらない", () => {
  assert.deepEqual(exportedFiles(manifest, [], ["docs/a.md", "docs/a.md.bak", "kit/x.mjs"]), [
    "docs/a.md",
    "kit/x.mjs",
  ]);
});

test("manifest に無いプリセットの名前は、何も足さない（コピー先の .kit-version に、無くなったプリセットが残っているとき）", () => {
  assert.deepEqual(exportedFiles(manifest, ["gone"], ["docs/a.md", "biome.json"]), ["docs/a.md"]);
  assert.deepEqual(createdPaths(manifest, ["gone"]), ["a.json"]);
  assert.deepEqual(
    createdFiles(manifest, ["gone"], () => null),
    { "a.json": "{}\n" },
  );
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

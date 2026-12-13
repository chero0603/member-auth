// kit.config.json（このリポジトリに固有の値を 1 か所に集めたもの）の形の判定（kit/config.ts）
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { parseKitConfig } from "../kit/config.ts";

const real: unknown = JSON.parse(readFileSync(new URL("../kit.config.json", import.meta.url), "utf8"));

test("このリポジトリの kit.config.json は、形が正しい", () => {
  const parsed = parseKitConfig(real);
  assert.ok("config" in parsed, JSON.stringify(parsed));
  assert.equal(typeof parsed.config.project.number, "number");
});

test("足りない項目と形の違う項目を、名前で挙げる", () => {
  const parsed = parseKitConfig({ project: { owner: "o", number: "2" }, commands: { check: "npm run check" } });
  assert.ok("problems" in parsed);
  for (const name of [
    "project.number",
    "commands.install",
    "commands.test",
    "commands.secrets",
    "commands.format",
    "formatExtensions",
    "dependencyFiles",
    "securityReviewPaths",
    "docs.rules",
    "docs.devProcess",
    "docs.shared",
    "bypass.extensions",
    "bypass.patterns",
  ]) {
    assert.ok(
      parsed.problems.some((p) => p.startsWith(`${name}（`)),
      `${name} を挙げる: ${parsed.problems.join(" / ")}`,
    );
  }
  assert.ok(!parsed.problems.some((p) => p.startsWith("project.owner（")), "正しい項目は挙げない");
  assert.ok(!parsed.problems.some((p) => p.startsWith("nodeVersionFile（")), "書かなくてよい項目は挙げない");
});

test("抑止の書き方は、正規表現として読めないと止める", () => {
  assert.ok(typeof real === "object" && real !== null);
  const parsed = parseKitConfig({
    ...real,
    bypass: { extensions: [".ts"], patterns: [{ pattern: "(", why: "壊れた式" }] },
  });
  assert.ok("problems" in parsed);
  assert.ok(
    parsed.problems.some((p) => p.startsWith("bypass.patterns[0].pattern（")),
    parsed.problems.join(" / "),
  );
  // 空にすると抑止の検査が黙って外れるので、ほかの一覧と同じく 1 つ以上を求める
  const empty = parseKitConfig({ ...real, bypass: { extensions: [".ts"], patterns: [] } });
  assert.ok(
    "problems" in empty && empty.problems.some((p) => p.startsWith("bypass.patterns（")),
    JSON.stringify(empty),
  );
});

test("kit.config.json の形でなければ止める", () => {
  for (const value of [null, "text", []]) {
    const parsed = parseKitConfig(value);
    assert.ok("problems" in parsed && parsed.problems.length > 0, JSON.stringify(value));
  }
});

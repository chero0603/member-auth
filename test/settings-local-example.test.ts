// Mac など新しいマシンで .claude/settings.local.json（git に入らない手元の設定）を作るときの見本が、写して使える形のままか。
// 手元の設定をそのまま見本に写すと、そのマシンの gh の設定の場所（絶対パス）が入ってしまうので止める
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readExample(): Record<string, unknown> {
  const parsed: unknown = JSON.parse(
    readFileSync(new URL("../.claude/settings.local.example.json", import.meta.url), "utf8"),
  );
  assert.ok(isRecord(parsed), "見本は JSON のオブジェクトにする");
  return parsed;
}

test("見本の最上位は env・permissions・enabledPlugins だけ", () => {
  assert.deepEqual(Object.keys(readExample()).sort(), ["enabledPlugins", "env", "permissions"]);
});

test("見本の GH_CONFIG_DIR は、マシンごとの値を書く場所を示す印のまま", () => {
  const env = readExample()["env"];
  assert.ok(isRecord(env), "env はオブジェクトにする");
  const dir = env["GH_CONFIG_DIR"];
  assert.ok(typeof dir === "string", "env.GH_CONFIG_DIR を書く");
  assert.doesNotMatch(dir, /^([/~]|[A-Za-z]:)/, "そのマシンの実際のパスを入れない。写したあとで、そのマシンの値に直す");
});

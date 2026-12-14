// 飛ばしたテストがあれば検査を失敗させる reporter（kit/node/no-skip.mjs）。一時的なテストのファイルを、package.json の検査と
// 同じ reporter の付け方で実際に動かす
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { z } from "zod";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
/** package.json の検査（scripts.check）が node --test に付けている、reporter の引数 */
const REPORTERS =
  readFileSync(join(ROOT, "package.json"), "utf8").match(/--test-reporter(?:-destination)?=[^\s"\\]+/g) ?? [];

// process は Workers の型で any になっているので、形を確かめて受け取る
const { env } = z
  .object({ env: z.custom<Record<string, string | undefined>>((v) => typeof v === "object" && v !== null) })
  .parse(globalThis.process);

/** lines をテストのファイルに書いて動かす。found は、見つけたものの「行の番号: 題名」 */
function run(t: TestContext, lines: string[]) {
  const dir = mkdtempSync(join(tmpdir(), "no-skip-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "a.test.mjs");
  writeFileSync(file, ['import { describe, test } from "node:test";', ...lines, ""].join("\n"));
  // このテスト自身が node --test の中で動いているので、その印を渡さない（渡すと、中の node --test が何も動かさない）
  const r = spawnSync("node", ["--test", ...REPORTERS, file], {
    cwd: ROOT,
    env: { ...env, NODE_TEST_CONTEXT: undefined },
    encoding: "utf8",
  });
  const found = [...r.stderr.matchAll(/a\.test\.mjs:(\d+): (.*)$/gm)].map((m) => `${m[1]}: ${m[2]}`);
  return { status: r.status, found };
}

test("飛ばした・やり残しのテストがあれば、書き方に依らず、行と題名を出して失敗する", (t) => {
  const { status, found } = run(t, [
    'test("1 つ目のキー", { skip: true }, () => {});',
    'test("2 つ目のキー", { timeout: 2000, skip: "理由" }, () => {});',
    'test("改行", {',
    "  timeout: 2000,",
    "  todo: true,",
    "}, () => {});",
    'test.skip("メソッド", () => {});',
    'test("実行中", (t) => t.skip());',
    'describe.skip("まとまり", () => {});',
    'test("ふつう", () => {});',
  ]);
  assert.equal(status, 1);
  assert.deepEqual(found, [
    "2: 1 つ目のキー",
    "3: 2 つ目のキー",
    "4: 改行",
    "8: メソッド",
    "9: 実行中",
    "10: まとまり",
  ]);
});

test("飛ばし・やり残しは、1 つだけでも失敗する（中身が落ちるやり残しも）", (t) => {
  for (const line of [
    'test("a", { skip: true }, () => {});',
    'test("a", { todo: true }, () => {});',
    'test("a", { todo: true }, () => { throw new Error("x"); });',
  ])
    assert.deepEqual(run(t, [line]), { status: 1, found: ["2: a"] }, line);
});

test("飛ばしたテストが無ければ、何も出さずに通る", (t) => {
  const lines = ['test("a", { skip: false }, () => {});', 'describe("b", () => void test("c", () => {}));'];
  assert.deepEqual(run(t, lines), { status: 0, found: [] });
});

test("落ちたテストがあれば、今までどおり失敗する", (t) => {
  assert.deepEqual(run(t, ['test("a", () => { throw new Error("x"); });']), { status: 1, found: [] });
});

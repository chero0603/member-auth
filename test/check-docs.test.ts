// 文書の検査（scripts/check-docs.mjs）のうち、人とClaude Code の両方が読む文書（README.md・docs/*.md）の上限と、
// 文書に書いたパスが実在すること。一時的なディレクトリに文書を置き、その中で検査を実行する
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(new URL("../scripts/check-docs.mjs", import.meta.url));
/** README.md と docs/*.md の 1 ファイルの上限（1 回の Read で読める量） */
const LIMIT = 20000;

/** 検査が読むディレクトリと CLAUDE.md だけがある、文書の置き場所 */
function docs(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "check-docs-"));
  for (const d of [".claude/agents", ".claude/rules", ".claude/skills", "docs"])
    mkdirSync(join(dir, d), { recursive: true });
  writeFileSync(join(dir, "CLAUDE.md"), "# 決まり\n");
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
  return dir;
}

const check = (dir: string) => spawnSync("node", [SCRIPT], { cwd: dir, encoding: "utf8" });

test("README.md と docs/*.md が、1 ファイルの上限に収まり、書いたパスが実在すれば通る", (t) => {
  const dir = docs({
    "README.md": `# 概要\n\n手順は \`docs/setup.md\` を見る。\n${"あ".repeat(LIMIT - 100)}\n`,
    "docs/setup.md": "# 手順\n\n戻るときは `README.md` を見る。\n",
  });
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const r = check(dir);
  assert.equal(r.status, 0, r.stderr);
});

test("README.md か docs/*.md が 1 ファイルの上限を超えると止める", (t) => {
  for (const name of ["README.md", "docs/rules.md"]) {
    const dir = docs({ [name]: `# 長い\n${"あ".repeat(LIMIT + 1)}\n` });
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const r = check(dir);
    assert.equal(r.status, 1, name);
    assert.match(r.stderr, new RegExp(`${name.replace(".", "\\.")}: \\d+ 文字（1 ファイルの上限 ${LIMIT}）`), name);
  }
});

test("README.md か docs/*.md に、実在しないパスを書くと止める", (t) => {
  for (const name of ["README.md", "docs/setup.md"]) {
    const dir = docs({ [name]: "# 手順\n\n詳しくは `docs/missing.md` と `src/nothing.ts` を見る。\n" });
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const r = check(dir);
    assert.equal(r.status, 1, name);
    assert.match(r.stderr, /docs\/missing\.md がありません/, name);
    assert.match(r.stderr, /src\/nothing\.ts がありません/, name);
  }
});

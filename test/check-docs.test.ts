// 文書の検査（kit/check-docs.mjs）のうち、AI エージェント向けの指示（AGENTS.md。CLAUDE.md を置かない）と、人と AI エージェントの
// 両方が読む文書（kit.config.json の docs.shared。README.md・docs/*.md）の上限と、文書に書いたパスが実在すること。一時的な git
// リポジトリに文書を置き、その中で検査を実行する
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(new URL("../kit/check-docs.mjs", import.meta.url));
const CONFIG = fileURLToPath(new URL("../kit.config.json", import.meta.url));
/** README.md と docs/*.md の 1 ファイルの上限（1 回の Read で読める量） */
const LIMIT = 20000;

/**
 * 検査が読むディレクトリと AGENTS.md、このリポジトリの kit.config.json、そこに書いた業務ルール・開発の進め方・依存の更新の観点の文書、
 * git が管理する src/ だけがある、文書の置き場所（パスとして確かめるのは、git が管理するディレクトリで始まるもの）
 */
function docs(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "check-docs-"));
  for (const d of [".claude/agents", ".claude/rules", ".claude/skills", "docs", "src"])
    mkdirSync(join(dir, d), { recursive: true });
  copyFileSync(CONFIG, join(dir, "kit.config.json"));
  writeFileSync(join(dir, "AGENTS.md"), "# 決まり\n");
  writeFileSync(join(dir, "docs/rules.md"), "# 業務ルール\n");
  writeFileSync(join(dir, "docs/dev-process.md"), "# 開発の進め方\n");
  writeFileSync(join(dir, "docs/dependency-review.md"), "# 依存の更新の観点\n");
  writeFileSync(join(dir, "src/app.ts"), "export {};\n");
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
  execFileSync("git", ["init", "-q"], { cwd: dir });
  execFileSync("git", ["add", "."], { cwd: dir });
  return dir;
}

const check = (dir: string) => spawnSync("node", [SCRIPT], { cwd: dir, encoding: "utf8" });

/** AI エージェント向けの文書（AGENTS.md と .claude/ の Markdown）の 1 ファイルの上限 */
const AGENT_FILE_LIMIT = 3000;

test("AGENTS.md は AI エージェント向けの文書として、1 ファイルの上限の対象になる", (t) => {
  const within = docs({ "AGENTS.md": `# 決まり\n${"あ".repeat(AGENT_FILE_LIMIT - 10)}\n` });
  t.after(() => rmSync(within, { recursive: true, force: true }));
  assert.equal(check(within).status, 0, check(within).stderr);
  const over = docs({ "AGENTS.md": `# 決まり\n${"あ".repeat(AGENT_FILE_LIMIT)}\n` });
  t.after(() => rmSync(over, { recursive: true, force: true }));
  const r = check(over);
  assert.equal(r.status, 1);
  assert.match(r.stderr, new RegExp(`AGENTS\\.md: \\d+ 文字（1 ファイルの上限 ${AGENT_FILE_LIMIT}）`));
});

test("CLAUDE.md・.claude/CLAUDE.md・CLAUDE.local.md のどれかがあると止める（あると Claude Code は AGENTS.md を読まない）", (t) => {
  // CLAUDE.local.md は人の手元にだけ置く（git に入れない）ファイルなので、git に足さなくても止める
  for (const name of ["CLAUDE.md", ".claude/CLAUDE.md", "CLAUDE.local.md"]) {
    const dir = docs({});
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    writeFileSync(join(dir, name), "# 決まり\n");
    const r = check(dir);
    assert.equal(r.status, 1, name);
    assert.match(r.stderr, new RegExp(`${name.replaceAll(".", "\\.")}: .*AGENTS\\.md`), name);
  }
});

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

test("パスが実在するかは git から見て決める: git に入らない手元のファイル（.gitignore で外したもの）は、無くても書いてよい", (t) => {
  // 手元にファイルがあっても無くても同じ結果にする（手元では通り、CI では落ちる、を無くす）
  const dir = docs({
    ".gitignore": "src/local.json\n",
    "README.md": "# 概要\n\n手元の設定は `src/local.json` に置く。\n",
  });
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const r = check(dir);
  assert.equal(r.status, 0, r.stderr);
});

test("まだ git に足していない新しいファイルも、実在するものとして扱う（足す前の検査で止めない）", (t) => {
  const dir = docs({ "README.md": "# 概要\n\n新しい手順は `docs/new.md` にある。\n" });
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, "docs/new.md"), "# 新しい手順\n");
  const r = check(dir);
  assert.equal(r.status, 0, r.stderr);
});

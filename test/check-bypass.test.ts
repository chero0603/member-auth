// チェックを迂回する書き方の検査（kit/check-bypass.mjs）。一時的な git リポジトリにファイルを置き、その中で検査を実行する。
// このファイルも検査にかかるので、止める書き方はそのまま書かず、つないで作る
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { isRecord, parseKitConfig } from "../kit/config.ts";

const SCRIPT = fileURLToPath(new URL("../kit/check-bypass.mjs", import.meta.url));

/** path の設定。ひな形は埋めていない項目があるので、base で補う */
function config(path: string, base: object = {}) {
  const raw: unknown = JSON.parse(readFileSync(new URL(`../${path}`, import.meta.url), "utf8"));
  assert.ok(isRecord(raw));
  const parsed = parseKitConfig({ ...raw, ...base });
  assert.ok("config" in parsed, JSON.stringify(parsed));
  return parsed.config;
}
const real = config("kit.config.json");
/** 確かめる設定: このリポジトリの書き方と、書き出した先に渡すひな形の書き方 */
const CONFIGS = {
  "kit.config.json": real,
  ひな形: config("kit/node/kit.config.template.json", { project: real.project, docs: real.docs }),
};

const KEYS = ["only", "skip", "todo"];
const OPTION = "テストの絞り込み・飛ばし（node:test のオプション）";

/** text を a.test.ts に書いて検査する。found は見つけたもの（「行の番号: 理由: 書いた行」） */
function check(t: TestContext, text: string, bypass = real.bypass) {
  const dir = mkdtempSync(join(tmpdir(), "check-bypass-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, "kit.config.json"), JSON.stringify({ ...real, bypass }));
  writeFileSync(join(dir, "a.test.ts"), text);
  execFileSync("git", ["init", "-q"], { cwd: dir });
  const r = spawnSync("node", [SCRIPT], { cwd: dir, encoding: "utf8" });
  const found = r.stderr.split("\n").flatMap((line) => /^ {2}a\.test\.ts:(.*)$/.exec(line)?.[1] ?? []);
  assert.equal(r.status, found.length ? 1 : 0, r.stderr);
  return found;
}

test("オプションを改行して書いた飛ばし・絞り込みを、1 行の形と同じに止め、書いた行の番号を出す", (t) => {
  for (const [name, { bypass }] of Object.entries(CONFIGS)) {
    for (const key of KEYS) {
      const option = `${key}: process.platform === "win32",`;
      const text = ['import { test } from "node:test";', 'test("長い題名", {', `  ${option}`, "}, () => {});", ""];
      assert.deepEqual(check(t, text.join("\n"), bypass), [`3: ${OPTION}: ${option}`], `${name} ${key}`);
      assert.deepEqual(check(t, text.join("\r\n"), bypass), [`3: ${OPTION}: ${option}`], `${name} ${key}（CRLF）`);
      // 空の行をはさんでも、{ の行や空の行ではなく、書いた行を指す
      text.splice(2, 0, "", "");
      assert.deepEqual(check(t, text.join("\n"), bypass), [`5: ${OPTION}: ${option}`], `${name} ${key}（空の行）`);
    }
  }
});

test("1 行で書いたものは、今までと同じに、行ごとに 1 回ずつ止める", (t) => {
  const lines: [string, string][] = [
    [`// ${"oxlint"}-disable-next-line no-console`, "lint の抑止コメント"],
    [`/* ${"eslint"}-enable */`, "lint の抑止コメント"],
    [`// ${"biome"}-ignore format: 例`, "整形の抑止コメント"],
    ...["ignore", "expect-error", "nocheck"].map((s): [string, string] => [`// @ts-${s}`, "型検査の抑止コメント"]),
    ...KEYS.flatMap((key): [string, string][] => [
      [`test.${key}("題名", () => {});`, "テストの絞り込み・飛ばし"],
      [`describe.${key} ("題名", () => {});`, "テストの絞り込み・飛ばし"],
      [`test("題名", { ${key}: true }, () => {});`, OPTION],
    ]),
  ];
  for (const [name, { bypass }] of Object.entries(CONFIGS)) {
    // 前後に空の行と、オプションの無いテストを置く
    const text = lines.flatMap(([line]) => ["", line, "", 'test("題名", () => {', "});"]).join("\n");
    const expected = lines.map(([line, why], i) => `${i * 5 + 2}: ${why}: ${line}`);
    assert.deepEqual(check(t, text, bypass), expected, name);
  }
});

test("飛ばし・絞り込みでないものは、改行があっても止めない", (t) => {
  const text = [
    "const step = {",
    '  name: "only",',
    "  skipped: 1,",
    "};",
    "const next = (s: string) => {",
    '  return s === "todo"',
    '    ? "skip"',
    '    : "stop";',
    "};",
    'test("題名", {',
    "  timeout: 1000,",
    "}, () => {",
    "  // skip: 説明の文",
    "});",
    "test",
    "  .before(() => {});",
  ].join("\n");
  for (const [name, { bypass }] of Object.entries(CONFIGS)) assert.deepEqual(check(t, text, bypass), [], name);
});

test("^・$ は行の始めと終わりで、. は改行をまたがず、1 行で当たるものは次の行によらず止める", (t) => {
  const bypass = (pattern: string) => ({ extensions: [".ts"], patterns: [{ pattern, why: "例" }] });
  assert.deepEqual(check(t, "a\nmark\nmark b\n", bypass("^mark$")), ["2: 例: mark"]);
  assert.deepEqual(check(t, "\n\n  mark\n\n", bypass("^\\s*mark\\s*$")), ["3: 例: mark"]);
  assert.deepEqual(check(t, "a\nbegin\nend\nbegin\nend b\n", bypass("^begin\\s+end$")), ["2: 例: begin"]);
  assert.deepEqual(check(t, "begin\nend\nbegin end\n", bypass("begin.*end")), ["3: 例: begin end"]);
  // 行の終わりの改行だけに当たるものは、増やさない
  assert.deepEqual(check(t, "mark\nmark b\n", bypass("mark\\s")), ["2: 例: mark b"]);
  // 次の行に ok があっても、行だけで当たるものは止める
  assert.deepEqual(check(t, "mark\nok\n", bypass("mark(?!\\s*ok)")), ["1: 例: mark"]);
});

// バグ修正の PR の再現テストが、修正前のコードで落ちるかの確かめ。判定（kit/regression.ts）と、作業ツリーを修正前に戻して
// 流す処理（kit/run-regression.mjs。一時的な git リポジトリで、本物の node --test を動かす）
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { parseKitConfig } from "../kit/config.ts";
import { regressionBlocker, regressionPlan } from "../kit/regression.ts";

const TESTS = [
  { paths: ["test/"], extensions: [".test.ts"], command: "node --test" },
  { paths: ["e2e/"], extensions: [".mjs"], command: "node e2e.mjs" },
];
const all = () => true;

test("確かめ方: 変えたテストを置き場所ごとのコマンドに渡し、テストの置き場所に無いファイルだけを修正前に戻す", () => {
  const changed = ["src/a.ts", "test/a.test.ts", "test/helpers.ts", "e2e/01.mjs", "docs/a.md", "test/gone.test.ts"];
  assert.deepEqual(
    regressionPlan("fix/9-a", TESTS, changed, (file) => file !== "test/gone.test.ts"),
    {
      runs: [
        { command: "node --test", files: ["test/a.test.ts"] },
        { command: "node e2e.mjs", files: ["e2e/01.mjs"] },
      ],
      before: ["src/a.ts", "docs/a.md"],
    },
  );
});

test("確かめ方: このリポジトリの設定では、足した e2e の項目と、それを読み込む scripts/e2e.mjs を PR のまま残す。e2e の補助のファイルだけの変更は、テストの変更と数えない", () => {
  const parsed = parseKitConfig(JSON.parse(readFileSync(new URL("../kit.config.json", import.meta.url), "utf8")));
  assert.ok("config" in parsed);
  const tests = parsed.config.regressionTests;
  const support = ["scripts/e2e.mjs", "e2e/harness.mjs", "e2e/helpers.mjs"];
  assert.deepEqual(regressionPlan("fix/9-a", tests, ["src/a.ts", "e2e/10-a.mjs", ...support], all), {
    runs: [{ command: "node --no-warnings scripts/e2e.mjs", files: ["e2e/10-a.mjs"] }],
    before: ["src/a.ts"],
  });
  assert.match(JSON.stringify(regressionPlan("fix/9-a", tests, ["src/a.ts", ...support], all)), /テストがありません/);
});

test("確かめ方: テストの変更が無い（補助のファイルだけ、消しただけも含む）fix/ の PR は止める", () => {
  for (const changed of [["src/a.ts"], ["src/a.ts", "test/helpers.ts"]]) {
    assert.match(JSON.stringify(regressionPlan("fix/9-a", TESTS, changed, all)), /テストがありません/);
  }
  assert.match(JSON.stringify(regressionPlan("fix/9-a", TESTS, ["test/a.test.ts"], () => false)), /テストがありません/);
});

test("確かめ方: fix/ 以外のブランチと、regressionTests を書いていないプロジェクトでは行わない", () => {
  for (const branch of ["feat/9-a", "chore/9-fix/a", "dependabot/npm/x"]) {
    assert.equal(regressionPlan(branch, TESTS, ["src/a.ts"], all), null);
  }
  assert.equal(regressionPlan("fix/9-a", undefined, ["src/a.ts"], all), null);
});

test("合否: 修正前のコードでどれかが落ちれば通し、すべて通れば止める", () => {
  assert.equal(regressionBlocker([1]), null);
  assert.equal(regressionBlocker([0, 1]), null);
  assert.match(String(regressionBlocker([0, 0])), /修正前のコードでも通りました/);
});

/** main に誤りのある src/add.ts がある一時的なリポジトリで、files（null は消す）をコミットした fix/ の PR を確かめる */
function check(t: { after: (fn: () => void) => void }, files: Record<string, string | null>, command = "node --test") {
  const base = mkdtempSync(join(tmpdir(), "regression-"));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const dir = join(base, "work");
  mkdirSync(dir);
  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "user.name=test", "-c", "user.email=test@example.com", ...args], {
      cwd: dir,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
  const commit = (changes: Record<string, string | null>) => {
    for (const [name, text] of Object.entries(changes)) {
      mkdirSync(dirname(join(dir, name)), { recursive: true });
      if (text === null) rmSync(join(dir, name));
      else writeFileSync(join(dir, name), text);
    }
    git("add", "-A");
    git("commit", "-q", "-m", "変更");
  };
  git("init", "-q", "-b", "main");
  git("config", "core.autocrlf", "false");
  commit({ "test/fixture.test.ts": 'throw new Error("fixture failure");\n', "test/pass.test.ts": "export {};\n" });
  commit({ "src/add.ts": "export const add = (a: number, b: number) => a - b;\n", "src/old.ts": "export {};\n" });
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  git("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main");
  git("symbolic-ref", "refs/kit/checkout", "refs/remotes/origin/main");
  git("switch", "-q", "-c", "fix/9-add");
  commit(files);
  const module = new URL("../kit/run-regression.mjs", import.meta.url).href;
  const tests = [{ ...TESTS[0], command }];
  // このテスト自体が node --test の中で動くので、内側の node --test を別の実行として動かす
  const script = `delete process.env.NODE_TEST_CONTEXT;
const { runRegression } = await import(${JSON.stringify(module)});
try { console.log(runRegression("fix/9-add", ${JSON.stringify(tests)})); }
catch (e) { console.error(e.message); process.exitCode = 1; }`;
  const r = spawnSync("node", ["--no-warnings", "--input-type=module", "-e", script], {
    cwd: dir,
    encoding: "utf8",
  });
  return { ...r, dirty: git("status", "--porcelain"), add: readFileSync(join(dir, "src/add.ts"), "utf8") };
}

const FIXED = "export const add = (a: number, b: number) => a + b;\n";
test("新規テストだけ、または既存テストとの混在なら追加したテストで従来の再現判定をする", (t) => {
  const added = { "test/new.test.ts": 'throw new Error("new failure");\n' };
  for (const files of [added, { ...added, "test/fixture.test.ts": "export {};\n" }]) {
    const r = check(t, files);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /new failure/);
    assert.doesNotMatch(r.stdout, /修正後のコード|fixture failure/);
    assert.equal(r.dirty, "");
  }
});

test("既存テストの変更にテスト以外の変更か削除が混ざれば、直したテストを修正前のコードで流す従来の判定をする", (t) => {
  const addTest = `import assert from "node:assert/strict";
import { add } from "../src/add.ts";
assert.equal(add(1, 2), 3);
`;
  const mixed = check(t, { "src/add.ts": FIXED, "test/fixture.test.ts": addTest });
  assert.equal(mixed.status, 0, mixed.stderr);
  assert.match(mixed.stdout, /-1 !== 3/);
  assert.doesNotMatch(mixed.stdout, /修正後のコード|fixture failure/);
  assert.deepEqual([mixed.dirty, mixed.add], ["", FIXED]);
  const removed = check(t, { "test/fixture.test.ts": "export {};\n", "test/pass.test.ts": null });
  assert.equal(removed.status, 1);
  assert.match(removed.stderr, /修正前のコードでも通りました/);
  assert.doesNotMatch(removed.stderr, /修正後のコード|fixture failure/);
  assert.equal(removed.dirty, "");
});

test("既存テストだけの変更は修正前の失敗と修正後の成功を両方確かめて復元する", (t) => {
  const r = check(t, { "test/fixture.test.ts": "export {};\n" });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /fixture failure/);
  assert.match(r.stdout, /修正後のコード。終了コード 0/);
  assert.equal(r.dirty, "");
  const broken = check(t, { "test/fixture.test.ts": 'throw new Error("still broken");\n' });
  assert.equal(broken.status, 1);
  assert.match(broken.stderr, /still broken/);
  assert.equal(broken.dirty, "");
  const passing = check(t, { "test/pass.test.ts": "export const value = 1;\n" });
  assert.equal(passing.status, 1);
  assert.match(passing.stderr, /修正前のコードでも通りました/);
  assert.equal(passing.dirty, "");
});
const testOf = (a: number, b: number, sum: number) => `import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { test } from "node:test";
import { add } from "../src/add.ts";
test("足す", () => {
  assert.deepEqual([existsSync("src/new.ts"), existsSync("src/old.ts")], [false, true], "足した・消したファイルも修正前に戻す");
  assert.equal(add(${a}, ${b}), ${sum});
});
`;

test("修正前のコードで落ちる再現テストは、出力を返し、作業ツリーを元に戻す", (t) => {
  const files = { "src/add.ts": FIXED, "src/new.ts": "export {};\n", "src/old.ts": null };
  const r = check(t, { ...files, "test/add.test.ts": testOf(1, 2, 3) });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^\$ node --test test\/add\.test\.ts（修正前のコード。終了コード 1）/);
  assert.match(r.stdout, /-1 !== 3/, "Issue の症状と比べられるよう、落ちた理由が入っている");
  assert.deepEqual([r.dirty, r.add], ["", FIXED]);
});

test("修正前のコードでも通るテストだけなら、理由と出力を出して止まり、作業ツリーを元に戻す", (t) => {
  const files = { "src/add.ts": FIXED, "src/new.ts": "export {};\n", "src/old.ts": null };
  const r = check(t, { ...files, "test/add.test.ts": testOf(1, 0, 1) });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /修正前のコードでも通りました/);
  assert.deepEqual([r.dirty, r.add], ["", FIXED]);
});

test("コマンドを始められないことと、合図で止められたことは、テストが落ちたとみなさずに止まり、作業ツリーを元に戻す", (t) => {
  const killed = 'process.kill(process.pid, "SIGKILL");\n';
  for (const [command, text] of [
    ["no-such-command", testOf(1, 2, 3)],
    ["node", killed],
  ] as const) {
    const r = check(t, { "src/add.ts": FIXED, "test/add.test.ts": text }, command);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /終わりませんでした（.*(?:no-such-command|SIGKILL)/);
    assert.deepEqual([r.dirty, r.add], ["", FIXED]);
  }
});

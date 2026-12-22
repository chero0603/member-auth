// npm run verify（kit/verify.mjs）を始めてよいかの判定（kit/gate.ts）と、npm の依存の判定（kit/npm.ts）と、
// セキュリティの審査が要るかの判定（kit/gate.ts。kit/review-input.mjs が使う）
import assert from "node:assert/strict";
import { decision as test } from "./decision.ts";
import { readFileSync } from "node:fs";
import { nodeVersionBlocker, securityReviewFiles, type VerifyState, verifyBlockers } from "../kit/gate.ts";
import { lockfileProblems, needsCleanInstall } from "../kit/npm.ts";

const SHA = "a".repeat(40);
const READY: VerifyState = { primary: "main", base: "main", dirty: false, head: SHA, prHead: SHA, containsMain: true };

test("未コミットの変更が無く、push 済みで PR の最新のコミットと同じで、最新の main が入っていれば始められる", () => {
  assert.deepEqual(verifyBlockers(READY), []);
});

test("始められないときは、それぞれの理由と次にすることを返す", () => {
  const cases: [Partial<VerifyState>, RegExp][] = [
    [{ dirty: true }, /未コミットの変更があります。コミットして/],
    [{ prHead: null }, /PR がありません。push して PR を作って/],
    [{ prHead: "b".repeat(40) }, /PR の最新のコミットと違います。push する/],
    [{ containsMain: false }, /最新の origin\/main が入っていません。.*取り込んで push/],
  ];
  for (const [over, expected] of cases) {
    const blockers = verifyBlockers({ ...READY, ...over });
    assert.ok(Array.isArray(blockers));
    assert.equal(blockers.length, 1, JSON.stringify(over));
    assert.match(blockers[0] ?? "", expected);
  }
  assert.equal(
    verifyBlockers({ ...READY, dirty: true, head: SHA, prHead: null, containsMain: false }).length,
    3,
    "まとめて知らせる",
  );
});

test("npm ci（lockfile のとおりの入れ直し）は、入れてある依存が今の依存のファイルのものと違うときに行う", () => {
  const current = { "package.json": "1".repeat(64), "package-lock.json": "2".repeat(64) };
  const ok = { current, installed: current, treeOk: true };
  assert.equal(needsCleanInstall(ok), false, "前に npm ci したときと同じで、npm の検査も通る");
  // main から取り込んだ依存の更新や、ほかのブランチで入れた node_modules が残っているとき（ブランチの差分では分からない）
  assert.equal(
    needsCleanInstall({ ...ok, installed: { ...current, "package-lock.json": "3".repeat(64) } }),
    true,
    "lockfile が違う",
  );
  // package-lock.json を更新し忘れたまま package.json だけを変えたとき（npm ci が「合っていない」で止める）
  assert.equal(
    needsCleanInstall({ ...ok, installed: { ...current, "package.json": "4".repeat(64) } }),
    true,
    "package.json",
  );
  assert.equal(needsCleanInstall({ ...ok, installed: null }), true, "まだ npm ci の控えが無い");
  // npm install --no-save などで node_modules だけが変わったとき（npm ls --all が失敗する）
  assert.equal(needsCleanInstall({ ...ok, treeOk: false }), true, "npm の検査が失敗");
  // kit.config.json の dependencyFiles を足したり外したりしたとき、前の控えとは比べられない
  assert.equal(needsCleanInstall({ ...ok, installed: { "package.json": "1".repeat(64) } }), true, "控えに無いファイル");
  assert.equal(
    needsCleanInstall({ ...ok, installed: { ...current, "x.lock": "5".repeat(64) } }),
    true,
    "控えにだけあるファイル",
  );
});

test("変えたファイルが securityReviewPaths（/ で終わるものはディレクトリ）に当たれば、セキュリティの審査が要る", () => {
  const paths = ["src/", "wrangler.jsonc", ".claude/"];
  assert.deepEqual(
    securityReviewFiles(["src/app.ts", "README.md", "wrangler.jsonc", ".claude/settings.json", "docs/rules.md"], paths),
    ["src/app.ts", "wrangler.jsonc", ".claude/settings.json"],
  );
  assert.deepEqual(securityReviewFiles(["README.md", "docs/rules.md", "srcx/a.ts", "wrangler.jsonc.bak"], paths), []);
  // kit.config.json（この一覧そのもの）を変えた PR は、一覧に書いてなくても見る（一覧からパスを消す変更を見逃さない）
  assert.deepEqual(securityReviewFiles(["kit.config.json"], []), ["kit.config.json"]);
});

test("Node のメジャー版が版のファイルと同じなら始められる（26・v26・26.1.0 のどの形でも読む）", () => {
  for (const text of ["26\n", "v26", "26.1.0", " 26 \n"]) {
    assert.equal(nodeVersionBlocker(".nvmrc", text, "26.15.0"), null, JSON.stringify(text));
  }
});

test("Node のメジャー版が版のファイルと違うときは、今の版・要る版・ファイルの名前・切り替え方を、ファイルとその中身から作る", () => {
  for (const [file, text, wanted] of [
    [".nvmrc", "26\n", "26"],
    [".node-version", "v22.18.0", "22"],
  ] as const) {
    const blocker = nodeVersionBlocker(file, text, "24.22.0") ?? "";
    assert.match(blocker, /^Node 24\.22\.0 で/, "今の版");
    assert.ok(blocker.includes(`Node ${wanted}（${file}。`), `要る版とファイル: ${blocker}`);
    assert.ok(blocker.includes(`nvm use ${wanted}`), `切り替え方: ${blocker}`);
  }
  assert.notEqual(
    nodeVersionBlocker(".nvmrc", "v26", "27.0.0"),
    null,
    "新しすぎる版でも止める（CI と同じ版で確かめるため）",
  );
});

test("版のファイルから版を読めないときは、始めずに、ファイルの名前と中身を入れた理由を返す", () => {
  for (const text of ["lts/*\n", "", "node-26"]) {
    const blocker = nodeVersionBlocker(".node-version", text, "26.15.0") ?? "";
    assert.ok(blocker.startsWith(`.node-version から Node の版を読めません（「${text.trim()}」）`), blocker);
  }
});

const R = "https://registry.npmjs.org";
const INTEGRITY = "sha512-AbC0+/xyz==";
/** レジストリから入る、決まった形のパッケージだけの lockfile。over で 1 つのパッケージの項目を差し替える */
const lock = (over: Record<string, unknown> = {}) => ({
  lockfileVersion: 3,
  packages: {
    "": { name: "app", dependencies: { hono: "5.0.1" } },
    "node_modules/hono": { version: "5.0.1", resolved: `${R}/hono/-/hono-5.0.1.tgz`, integrity: INTEGRITY },
    "node_modules/@scope/pkg": { version: "1.2.3", resolved: `${R}/@scope/pkg/-/pkg-1.2.3.tgz`, integrity: INTEGRITY },
    "node_modules/a/node_modules/b": { version: "2.0.0", resolved: `${R}/b/-/b-2.0.0.tgz`, integrity: INTEGRITY },
    // 先行版・ビルドの付いた版
    "node_modules/pre": {
      version: "1.0.0-beta.1+build.5",
      resolved: `${R}/pre/-/pre-1.0.0-beta.1+build.5.tgz`,
      integrity: INTEGRITY,
    },
    ...over,
  },
});

test("package-lock.json のすべてのパッケージが、レジストリの名前と版で決まる URL と sha512 の integrity を持てば通る", () => {
  assert.deepEqual(lockfileProblems(lock()), []);
  assert.deepEqual(
    lockfileProblems(JSON.parse(readFileSync("package-lock.json", "utf8"))),
    [],
    "このリポジトリの今の lockfile",
  );
});

test("レジストリの決まった形でないパッケージがあれば、そのパッケージを挙げて止める", () => {
  const hono = (entry: Record<string, unknown>) => ({ "node_modules/hono": { version: "5.0.1", ...entry } });
  const ok = { resolved: `${R}/hono/-/hono-5.0.1.tgz`, integrity: INTEGRITY };
  const cases: [string, Record<string, unknown>][] = [
    ["ほかのホスト", hono({ ...ok, resolved: "https://evil.example/hono-5.0.1.tgz" })],
    ["ほかのパッケージの tarball", hono({ ...ok, resolved: `${R}/evil/-/evil-1.0.0.tgz` })],
    ["ほかの版の tarball", hono({ ...ok, resolved: `${R}/hono/-/hono-4.0.0.tgz` })],
    ["git の依存", hono({ ...ok, resolved: "git+https://github.com/x/hono.git#0123abc" })],
    ["resolved が無い", hono({ integrity: INTEGRITY })],
    ["integrity が無い", hono({ resolved: ok.resolved })],
    ["integrity が sha1", hono({ ...ok, integrity: "sha1-AbC0+/xyz=" })],
    ["リンクの依存", { "node_modules/hono": { resolved: "../hono", link: true } }],
    // 「親の tarball に入っている」の印は lockfile の中の自己申告で、直下の項目に書いても npm は resolved から取る
    ["inBundle の印", hono({ ...ok, resolved: "https://evil.example/hono-5.0.1.tgz", inBundle: true })],
    // 別名（"npm:<本当の名前>@<版>"）の欄で、ほかのパッケージの tarball を、この場所の正しい形に見せる
    [
      "別名の欄",
      hono({ name: "evil", version: "1.0.0", resolved: `${R}/evil/-/evil-1.0.0.tgz`, integrity: INTEGRITY }),
    ],
    // 版に URL の区切りを入れて、組み立てた URL をほかのパッケージの tarball に向ける
    [
      "版に URL の区切り",
      hono({
        version: "5.0.1/../../../evil/-/evil-1.0.0",
        resolved: `${R}/hono/-/hono-5.0.1/../../../evil/-/evil-1.0.0.tgz`,
        integrity: INTEGRITY,
      }),
    ],
  ];
  for (const [why, over] of cases) {
    const problems = lockfileProblems(lock(over));
    assert.equal(problems.length, 1, why);
    assert.match(problems[0] ?? "", /node_modules\/hono/, why);
  }
  // 本当に親の tarball に入っているもの（resolved・integrity が無い）も、使っていないので止めて人が確かめる
  const bundled = lockfileProblems(lock({ "node_modules/a/node_modules/inner": { version: "1.0.0", inBundle: true } }));
  assert.ok(
    bundled.length > 0 && bundled.every((p) => p.startsWith("node_modules/a/node_modules/inner:")),
    "親の tarball",
  );
  // 場所の名前に URL の区切りを入れて、組み立てた URL をほかのパッケージの tarball に向ける
  const traversal = { version: "1.0.0", resolved: `${R}/../evil/-/evil-1.0.0.tgz`, integrity: INTEGRITY };
  assert.equal(lockfileProblems(lock({ "node_modules/../evil": traversal })).length, 1, "名前に URL の区切り");
});

test("lockfile の形でなければ止める", () => {
  for (const value of [null, {}, { packages: [] }, "text"]) {
    assert.match(lockfileProblems(value).join(), /packages/, JSON.stringify(value));
  }
});

test("lockfile の版は、先行版・ビルドのどの形（SemVer）も読む", () => {
  for (const version of ["1.0.0-1", "1.0.0-rc", "1.0.0-a.b.c", "1.0.0+5", "1.0.0+build", "1.0.0+b.10.c"]) {
    const entry = { version, resolved: `${R}/hono/-/hono-${version}.tgz`, integrity: INTEGRITY };
    assert.deepEqual(lockfileProblems(lock({ "node_modules/hono": entry })), [], version);
  }
});

test("lockfile の問題には、あるべき URL と今の値を出す。決まった形に余分なものが付いた値も止める", () => {
  const ok = { version: "5.0.1", resolved: `${R}/hono/-/hono-5.0.1.tgz`, integrity: INTEGRITY };
  const problems = (entry: unknown, path = "node_modules/hono") => lockfileProblems(lock({ [path]: entry }));
  const at = "node_modules/hono: resolved が、レジストリの決まった URL";
  assert.deepEqual(problems({ ...ok, resolved: "https://evil.example/x.tgz" }), [
    `${at}（${ok.resolved}）ではありません（https://evil.example/x.tgz）`,
  ]);
  assert.deepEqual(problems({ ...ok, resolved: undefined }), [`${at}（${ok.resolved}）ではありません（なし）`]);
  const unnamed = `${at}（名前か版が決まった形ではありません）ではありません（${ok.resolved}）`;
  assert.deepEqual(problems({ ...ok, version: "5" }), [unnamed]);
  assert.deepEqual(problems({ ...ok, version: ["5.0.1"] }), [unnamed], "版が文字列でない");
  for (const integrity of [`${INTEGRITY} sha1-AbC=`, `sha1-AbC= ${INTEGRITY}`, [INTEGRITY]]) {
    assert.deepEqual(problems({ ...ok, integrity }), ["node_modules/hono: integrity が sha512 ではありません"]);
  }
  const query = { ...ok, resolved: `${R}/a?x/-/a?x-5.0.1.tgz` };
  assert.equal(problems(query, "node_modules/a?x").length, 1, "名前の後ろに URL の区切り");
  assert.deepEqual(problems(null), ["node_modules/hono: 形が違います"]);
});

test("PR の対象が既定と一致しなければ検査を開始しない", () => {
  for (const [primary, other] of [
    ["main", "master"],
    ["master", "main"],
  ] as const) {
    assert.deepEqual(verifyBlockers({ ...READY, primary, base: primary }), []);
    assert.match(verifyBlockers({ ...READY, primary, base: other }).join(""), /既定ブランチ/);
    assert.match(verifyBlockers({ ...READY, primary, base: null }).join(""), /既定ブランチ/);
  }
});

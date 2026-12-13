// npm run verify（scripts/verify.mjs）を始めてよいかの判定と、npm ci が要るかの判定（src/verify-gate.ts）
import assert from "node:assert/strict";
import { test } from "node:test";
import { needsCleanInstall, nodeVersionBlocker, type VerifyState, verifyBlockers } from "../src/verify-gate.ts";

const SHA = "a".repeat(40);
const READY: VerifyState = { dirty: false, head: SHA, prHead: SHA, containsMain: true };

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
    assert.equal(blockers.length, 1, JSON.stringify(over));
    assert.match(blockers[0] ?? "", expected);
  }
  assert.equal(
    verifyBlockers({ dirty: true, head: SHA, prHead: null, containsMain: false }).length,
    3,
    "まとめて知らせる",
  );
});

test("npm ci（lockfile のとおりの入れ直し）は、入れてある依存が今の package.json・package-lock.json のものと違うときに行う", () => {
  const current = { packageJson: "1".repeat(64), lock: "2".repeat(64) };
  const ok = { current, installed: current, treeOk: true };
  assert.equal(needsCleanInstall(ok), false, "前に npm ci したときと同じで、npm の検査も通る");
  // main から取り込んだ依存の更新や、ほかのブランチで入れた node_modules が残っているとき（ブランチの差分では分からない）
  assert.equal(needsCleanInstall({ ...ok, installed: { ...current, lock: "3".repeat(64) } }), true, "lockfile が違う");
  // package-lock.json を更新し忘れたまま package.json だけを変えたとき（npm ci が「合っていない」で止める）
  assert.equal(
    needsCleanInstall({ ...ok, installed: { ...current, packageJson: "4".repeat(64) } }),
    true,
    "package.json",
  );
  assert.equal(needsCleanInstall({ ...ok, installed: null }), true, "まだ npm ci の控えが無い");
  // npm install --no-save などで node_modules だけが変わったとき（npm ls --all が失敗する）
  assert.equal(needsCleanInstall({ ...ok, treeOk: false }), true, "npm の検査が失敗");
});

test("Node のメジャー版が .nvmrc と同じなら始められる（.nvmrc は 26・v26・26.1.0 のどの形でも読む）", () => {
  for (const nvmrc of ["26\n", "v26", "26.1.0", " 26 \n"]) {
    assert.equal(nodeVersionBlocker(nvmrc, "26.15.0"), null, JSON.stringify(nvmrc));
  }
});

test("Node のメジャー版が .nvmrc と違うときは、今の版・要る版・切り替え方を返す", () => {
  const blocker = nodeVersionBlocker("26\n", "24.22.0") ?? "";
  assert.match(blocker, /24\.22\.0/, "今の版");
  assert.match(blocker, /26/, "要る版");
  assert.match(blocker, /nvm use/, "切り替え方");
  assert.notEqual(nodeVersionBlocker("v26", "27.0.0"), null, "新しすぎる版でも止める（CI と同じ版で確かめるため）");
});

test(".nvmrc から版を読めないときは、始めずに理由を返す", () => {
  assert.match(nodeVersionBlocker("lts/*", "26.15.0") ?? "", /\.nvmrc/);
  assert.match(nodeVersionBlocker("", "26.15.0") ?? "", /\.nvmrc/);
});

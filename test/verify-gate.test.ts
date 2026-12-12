// npm run verify（scripts/verify.mjs）を始めてよいかの判定と、npm ci が要るかの判定（src/verify-gate.ts）
import assert from "node:assert/strict";
import { test } from "node:test";
import { needsCleanInstall, type VerifyState, verifyBlockers } from "../src/verify-gate.ts";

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

test("npm ci（lockfile のとおりの入れ直し）は、package.json か package-lock.json を変えたときだけ行う", () => {
  assert.equal(needsCleanInstall(["package-lock.json"]), true);
  assert.equal(needsCleanInstall(["src/app.ts", "package.json"]), true);
  assert.equal(needsCleanInstall(["src/app.ts", "test/package.json.test.ts", "README.md"]), false);
  assert.equal(needsCleanInstall([]), false);
});

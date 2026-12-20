// 定期の起動が Claude Code を起動するかの判定（kit/attention.ts）。gh の出力（失敗なら null）から、終了コードと理由を決める。
// 開いている PR は作成者ごと受け取り、Dependabot の PR に絞る（gh pr list --author は検索の API で、リポジトリを読めない
// アカウントでも空の一覧を返して成功するため、無いと取り違える）
import assert from "node:assert/strict";
import { test } from "node:test";
import { attention } from "../kit/attention.ts";
import type { MutationWatch } from "../kit/mutation-watch.ts";

const none = "[]";
const dependabot = { login: "app/dependabot", is_bot: true };
const person = { login: "chero0603", is_bot: false };
const pr = (number: number, author = dependabot) => ({ number, author });
const prs = (...numbers: number[]) => JSON.stringify(numbers.map((n) => pr(n)));
const latest = (conclusion: string) => JSON.stringify([{ conclusion }]);
/** 週次の変異テストに起票が要らないときの見張りの結果 */
const quiet: MutationWatch = { code: 1, reason: "週次の変異テストは成功しているか、実行中" };

test("開いている Dependabot の PR があれば 0。理由に PR の番号を出す", () => {
  const result = attention(prs(12, 15), latest("success"), quiet);
  assert.equal(result.code, 0);
  assert.match(result.reasons.join("\n"), /#12, #15/);
});

test("Dependabot でない人の PR は数えない", () => {
  assert.equal(attention(JSON.stringify([pr(20, person)]), latest("success"), quiet).code, 1);
  const result = attention(JSON.stringify([pr(20, person), pr(21)]), latest("success"), quiet);
  assert.equal(result.code, 0);
  assert.match(result.reasons.join("\n"), /#21/);
  assert.doesNotMatch(result.reasons.join("\n"), /#20/);
});

test("既定ブランチの CI の最新が失敗なら 0", () => {
  const result = attention(none, latest("failure"), quiet);
  assert.equal(result.code, 0);
  assert.match(result.reasons.join("\n"), /既定ブランチの CI/);
});

test("どちらも無ければ 1（CI の最新が成功・実行中・まだ無い）", () => {
  assert.equal(attention(none, latest("success"), quiet).code, 1);
  // 実行中の run の conclusion は空。失敗と決まるまでは処理しない（/issue-run の手順 1 と同じく failure だけを見る）
  assert.equal(attention(none, latest(""), quiet).code, 1);
  assert.equal(attention(none, latest("cancelled"), quiet).code, 1);
  assert.equal(attention(none, none, quiet).code, 1);
});

test("片方を調べられなくても、もう片方に処理するものがあれば 0", () => {
  assert.equal(attention(prs(3), null, quiet).code, 0);
  assert.equal(attention(null, latest("failure"), quiet).code, 0);
});

test("処理するものが見つからず、どちらかを調べられなければ 2（無いと言い切れない）", () => {
  assert.equal(attention(null, latest("success"), quiet).code, 2);
  assert.equal(attention(none, null, quiet).code, 2);
  assert.equal(attention(null, null, quiet).code, 2);
});

test("gh の出力が JSON でない・形が違うときも、調べられなかったとして扱う", () => {
  for (const broken of [
    "",
    "not json",
    "{}",
    "[null]",
    JSON.stringify([{ number: "12", author: dependabot }]),
    JSON.stringify([{ number: 12 }]),
    JSON.stringify([{ number: 12, author: { is_bot: true } }]),
  ]) {
    assert.equal(attention(broken, latest("success"), quiet).code, 2, `Dependabot の PR: ${broken}`);
  }
  for (const broken of ["", "{}", '[{"conclusion":1}]', '[{"status":"completed"}]']) {
    assert.equal(attention(none, broken, quiet).code, 2, `既定ブランチの CI: ${broken}`);
  }
});

test("理由には、何を調べられなかったか、何も無かったことを書く", () => {
  assert.deepEqual(attention(null, null, quiet).reasons, [
    "開いている Dependabot の PR を調べられなかった",
    "既定ブランチの CI の最新を調べられなかった",
  ]);
  assert.deepEqual(attention(none, none, quiet).reasons, [
    "開いている Dependabot の PR も、既定ブランチの CI の失敗も、週次の変異テストの起票も無い",
  ]);
});

test("週次の変異テストに起票が要れば 0、調べられなければ（ほかに何も無いとき）2。見張らない結果（1）は判定を変えない", () => {
  const alert: MutationWatch = { code: 0, reason: "週次の変異テストの main での最新の実行が failure" };
  const result = attention(none, latest("success"), alert);
  assert.equal(result.code, 0);
  assert.deepEqual(result.reasons, [alert.reason]);
  const unknown: MutationWatch = { code: 2, reason: "週次の変異テストの実行を調べられなかった" };
  assert.equal(attention(none, latest("success"), unknown).code, 2);
  assert.equal(attention(prs(3), latest("success"), unknown).code, 0);
  assert.equal(attention(none, latest("success"), { code: 1, reason: "成功している" }).code, 1);
});

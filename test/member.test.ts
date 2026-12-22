import assert from "node:assert/strict";
import { decision as test } from "./decision.ts";
import {
  canRemove,
  otherLoginLabels,
  recommendsOtherLogins,
  canUseEmailLogin,
  cleanName,
  type LinkedAccount,
  onboarded,
  phoneOf,
  SUSPENDED,
} from "../src/domain/member.ts";
import { appConfig, member, PLACEHOLDER_EMAIL } from "./helpers.ts";

const OFF = { transport: "off" } as const;

test("会員登録が済んでいるのは、電話番号があるとき（ほかの必須の項目は、会員を作る時点でそろっている）", () => {
  assert.equal(phoneOf(member()), "09011112222");
  assert.equal(onboarded(member()), true);
  for (const phoneNumber of [null, ""]) {
    assert.equal(phoneOf(member({ phoneNumber })), null);
    assert.equal(onboarded(member({ phoneNumber })), false);
  }
});

test("メールの送信方法が無い環境では、メールのコードでのログインを使わない", () => {
  assert.equal(canUseEmailLogin(appConfig({ mail: OFF }), member()), false);
});

test("メールのコードでログインできるのは、確認済みの実際のアドレスがあるときだけ", () => {
  assert.equal(canUseEmailLogin(appConfig(), member()), true);
  assert.equal(canUseEmailLogin(appConfig(), member({ emailVerified: false })), false);
  assert.equal(canUseEmailLogin(appConfig(), member({ email: PLACEHOLDER_EMAIL })), false);
});

test("最後のログイン方法は外せない", () => {
  const line: LinkedAccount = { id: "a1", providerId: "line", accountId: "L1" };
  const google: LinkedAccount = { id: "a2", providerId: "google", accountId: "G1" };
  const lineOnly = member({ email: PLACEHOLDER_EMAIL });

  assert.equal(canRemove(appConfig(), lineOnly, [line], "line"), false, "LINE だけの会員は LINE を外せない");
  assert.equal(canRemove(appConfig(), lineOnly, [line, google], "line"), true, "Google が残れば外せる");
  assert.equal(canRemove(appConfig(), member(), [line], "line"), true, "メールのコードでログインできれば外せる");
  assert.equal(
    canRemove(appConfig({ mail: OFF }), member(), [line], "line"),
    false,
    "メールを送れない環境では、メールアドレスはログイン方法に数えない",
  );
  assert.equal(
    canRemove(appConfig({ providers: { line: true, google: false } }), lineOnly, [line, google], "line"),
    false,
    "設定から外した Google は、残るログイン方法に数えない",
  );
});

test("お名前は全角英数・空白をそろえ、空・31 文字以上・制御文字・<> は受け付けない", () => {
  assert.equal(cleanName("  山田  "), "山田");
  assert.equal(cleanName("ＴＡＲＯ"), "TARO");
  assert.equal(cleanName("山田　 \t太郎"), "山田 太郎");
  assert.equal(cleanName("あ".repeat(30)), "あ".repeat(30));
  assert.equal(cleanName("あ".repeat(31)), null);
  assert.equal(cleanName(""), null);
  assert.equal(cleanName("　"), null);
  assert.equal(cleanName("山\u0000田"), null);
  assert.equal(cleanName("<b>山田</b>"), null);
  assert.equal(cleanName(undefined), null);
  assert.equal(cleanName(123), null);
});

test("ログイン方法がメールアドレスだけの会員にだけ、ほかのログイン方法の登録を勧める", () => {
  const line: LinkedAccount = { id: "a1", providerId: "line", accountId: "L1" };
  assert.equal(recommendsOtherLogins(appConfig(), member(), [], 0), true, "メールアドレスだけ");
  assert.equal(recommendsOtherLogins(appConfig(), member(), [line], 0), false, "LINE もある");
  assert.equal(recommendsOtherLogins(appConfig(), member(), [], 1), false, "パスキーもある");
  assert.equal(
    recommendsOtherLogins(appConfig(), member({ email: PLACEHOLDER_EMAIL }), [line], 0),
    false,
    "メールアドレスでログインできない会員（LINE だけ）は対象でない",
  );
  assert.equal(recommendsOtherLogins(appConfig({ mail: OFF }), member(), [], 0), false, "メールを送れない環境");
  assert.equal(
    recommendsOtherLogins(appConfig({ providers: { line: false, google: true } }), member(), [line], 0),
    true,
    "止めている LINE のログイン方法は数えない（使えないため）",
  );
});

test("メールアドレスのほかのログイン方法の名前は、設定済みのものだけを並べる（顔・指紋はいつも使える）", () => {
  assert.deepEqual(otherLoginLabels(appConfig()), ["顔・指紋", "LINE", "Google"]);
  assert.deepEqual(otherLoginLabels(appConfig({ providers: { line: false, google: true } })), ["顔・指紋", "Google"]);
  assert.deepEqual(otherLoginLabels(appConfig({ providers: { line: false, google: false } })), ["顔・指紋"]);
});

test("利用停止のコードは、Better Auth の admin プラグインが停止中の会員のログインを断るときのコード", () => {
  // better-auth/dist/plugins/admin/admin.mjs の session.create.before が投げる APIError の code
  assert.equal(SUSPENDED, "BANNED_USER");
});

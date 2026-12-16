import assert from "node:assert/strict";
import { decision as test } from "./decision.ts";
import { isEmail, isSmtpAddress, isPlaceholderEmail, maskEmail } from "../src/domain/email.ts";
import { PLACEHOLDER_EMAIL } from "./helpers.ts";

test("メールアドレスの形を確かめる（254 文字まで）", () => {
  assert.equal(isEmail("taro@example.jp"), true);
  assert.equal(isEmail("taro@example"), false);
  assert.equal(isEmail("taro example@example.jp"), false);
  assert.equal(isEmail("taro@example.jp 様"), false);
  assert.equal(isEmail("@example.jp"), false);
  assert.equal(isEmail(`${"a".repeat(243)}@example.jp`), true);
  assert.equal(isEmail(`${"a".repeat(244)}@example.jp`), false);
});

test("画面に出すときは、先頭の 2 文字とドメインだけを残して伏せる", () => {
  assert.equal(maskEmail("taro@example.jp"), "ta**@example.jp");
  assert.equal(maskEmail("abc@example.jp"), "ab*@example.jp");
  assert.equal(maskEmail("taro"), "ta**@", "@ が無い値も伏せる");
});

test("@ より前が短いアドレスも、丸ごとは見せない（1 文字は全部伏せ、2 文字は先頭 1 文字だけ残す）", () => {
  assert.equal(maskEmail("a@example.jp"), "*@example.jp");
  assert.equal(maskEmail("ab@example.jp"), "a*@example.jp");
  // 見た目の 1 文字がいくつかの単位でできていても（𠮷、異体字セレクタ付きの ❤️、国旗）、1 文字として数える
  for (const c of ["𠮷", "❤️", "🇯🇵"]) assert.equal(maskEmail(`${c}@example.jp`), "*@example.jp", c);
});

test("LINE で登録した会員の内部用アドレスを見分ける", () => {
  assert.equal(isPlaceholderEmail(PLACEHOLDER_EMAIL), true);
  assert.equal(isPlaceholderEmail("taro@example.jp"), false);
});

test("SMTPの宛先は表示できるASCIIで、空白や区切り記号を許さない", () => {
  assert.equal(isSmtpAddress("user@example.jp"), true);
  for (const value of [" user@example.jp", "user@example.jp ", "<user@example.jp>", "a@b@c"])
    assert.equal(isSmtpAddress(value), false, value);
});

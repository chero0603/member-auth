import assert from "node:assert/strict";
import { test } from "node:test";
import { isEmail, isPlaceholderEmail, maskEmail } from "../src/domain/email.ts";
import { PLACEHOLDER_EMAIL } from "./helpers.ts";

test("メールアドレスの形を確かめる（254 文字まで）", () => {
  assert.equal(isEmail("taro@example.jp"), true);
  assert.equal(isEmail("taro@example"), false);
  assert.equal(isEmail("taro example@example.jp"), false);
  assert.equal(isEmail("@example.jp"), false);
  assert.equal(isEmail(`${"a".repeat(243)}@example.jp`), true);
  assert.equal(isEmail(`${"a".repeat(244)}@example.jp`), false);
});

test("画面に出すときは、先頭の 2 文字とドメインだけを残して伏せる", () => {
  assert.equal(maskEmail("taro@example.jp"), "ta**@example.jp");
  assert.equal(maskEmail("abc@example.jp"), "ab*@example.jp");
});

test("@ より前が短いアドレスも、丸ごとは見せない（1 文字は全部伏せ、2 文字は先頭 1 文字だけ残す）", () => {
  assert.equal(maskEmail("a@example.jp"), "*@example.jp");
  assert.equal(maskEmail("ab@example.jp"), "a*@example.jp");
  // 1 文字が 2 つの UTF-16 の単位でできていても（絵文字・𠮷 など）、文字として数える
  assert.equal(maskEmail("𠮷@example.jp"), "*@example.jp");
});

test("LINE で登録した会員の内部用アドレスを見分ける", () => {
  assert.equal(isPlaceholderEmail(PLACEHOLDER_EMAIL), true);
  assert.equal(isPlaceholderEmail("taro@example.jp"), false);
});

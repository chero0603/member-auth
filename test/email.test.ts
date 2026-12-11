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
  assert.ok(!maskEmail("a@example.jp").startsWith("a@"), "1 文字のアドレスもそのまま出さない");
});

test("LINE で登録した会員の内部用アドレスを見分ける", () => {
  assert.equal(isPlaceholderEmail(PLACEHOLDER_EMAIL), true);
  assert.equal(isPlaceholderEmail("taro@example.jp"), false);
});

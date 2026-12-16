// お名前の読み（セイ・メイ）の整形と検査（docs/rules.md「メールアドレス・電話番号・お名前を必須にする」）
import assert from "node:assert/strict";
import { decision as test } from "./decision.ts";
import { cleanKana, kanaError } from "../src/domain/kana.ts";

test("ひらがなはカタカナに、半角カナは全角に直す（ゔ・濁点・長音を含む）", () => {
  for (const [input, expected] of [
    ["やまだ", "ヤマダ"],
    ["ﾔﾏﾀﾞ", "ヤマダ"],
    ["ゔぃくとりあ", "ヴィクトリア"],
    ["ゆうこ", "ユウコ"],
    ["ジョー", "ジョー"],
    ["ジョン・スミス", "ジョン・スミス"],
    ["ﾀﾛｰ", "タロー"],
  ]) {
    assert.equal(cleanKana(input), expected, input);
  }
});

test("前後の空白を除き、途中の空白は 1 つにまとめる（全角の空白も）", () => {
  assert.equal(cleanKana("  ヤマダ  "), "ヤマダ");
  assert.equal(cleanKana("メアリー　　アン"), "メアリー アン");
});

test("カタカナでない文字は受け付けず、欄の名前と直し方を出す", () => {
  for (const input of ["山田", "yamada", "ヤマダ1", "ヤマダ!", "<ヤマダ>", "山田ヤマダ"]) {
    assert.equal(cleanKana(input), null, input);
    assert.equal(kanaError("セイ", input), "セイはカタカナで入力してください。", input);
  }
});

test("空なら入力を求め、31 文字以上なら 30 文字以内を求める", () => {
  for (const input of ["", "   ", undefined, 123]) {
    assert.equal(cleanKana(input), null);
    assert.equal(kanaError("メイ", input), "メイを入力してください。");
  }
  assert.equal(cleanKana("ア".repeat(30)), "ア".repeat(30));
  assert.equal(kanaError("セイ", "ア".repeat(30)), null, "30 文字は受け付ける");
  assert.equal(cleanKana("ア".repeat(31)), null);
  assert.equal(kanaError("セイ", "ア".repeat(31)), "セイは30文字以内で入力してください。");
});

test("受け付ける入力なら、誤りの文は無い", () => {
  assert.equal(kanaError("セイ", "やまだ"), null);
});

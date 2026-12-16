// 入力欄の整形と検査（src/domain/fields.ts。docs/rules.md「会員登録の流れ」）
import assert from "node:assert/strict";
import { decision as test } from "./decision.ts";
import { fieldError, lineUsername, normalizeField } from "../src/domain/fields.ts";

test("姓・名: 全角英数を半角に、前後の空白を除き、途中の空白を 1 つにまとめる", () => {
  assert.equal(normalizeField("name", "  山田　 花子 "), "山田 花子");
  assert.equal(normalizeField("name", "ＡＢＣ"), "ABC");
  assert.equal(normalizeField("name", "やまだ"), "やまだ");
  assert.equal(normalizeField("name", null), "");
  assert.equal(fieldError("name", "姓", "山".repeat(30)), null);
  assert.equal(fieldError("name", "姓", "  "), "姓を入力してください。");
  assert.equal(fieldError("name", "名", "あ".repeat(31)), "名は30文字以内で入力してください。");
  assert.equal(fieldError("name", "名", "<b>"), "名に「<」「>」や制御文字は使えません。");
});

test("セイ・メイ: ひらがな・半角カナをカタカナに直してから確かめる（src/domain/kana.ts）", () => {
  assert.equal(normalizeField("kana", "やまだ"), "ヤマダ");
  assert.equal(fieldError("kana", "セイ", "やまだ"), null);
  assert.equal(fieldError("kana", "セイ", "山田"), "セイはカタカナで入力してください。");
});

test("メールアドレス: 前後の空白を除き、全角を半角に、大文字を小文字に直す", () => {
  assert.equal(normalizeField("email", " Taro@Example.COM "), "taro@example.com");
  assert.equal(normalizeField("email", "ｔａｒｏ＠ｅｘａｍｐｌｅ．ｃｏｍ"), "taro@example.com");
  assert.equal(fieldError("email", "メールアドレス", "Taro@Example.com"), null);
  assert.equal(fieldError("email", "メールアドレス", ""), "メールアドレスを入力してください。");
  assert.equal(
    fieldError("email", "メールアドレス", "taro@example"),
    "メールアドレスは、taro@example.com のような形で入力してください。",
  );
});

test("電話番号: 全角数字を半角に、ハイフン・空白・括弧・+81 を除いてから確かめる", () => {
  assert.equal(normalizeField("phone", "０９０-１２３４-５６７８"), "09012345678");
  assert.equal(normalizeField("phone", "+81 (90) 1234 5678"), "09012345678");
  assert.equal(normalizeField("phone", "03-1234-5678"), "0312345678", "受け付けない番号も、区切りは取り除いて見せる");
  assert.equal(normalizeField("phone", "819012345678"), "09012345678", "+ の無い 81");
  assert.equal(normalizeField("phone", "81-1234"), "811234", "81 で始まっても、桁が合わなければ国番号とみなさない");
  assert.equal(fieldError("phone", "携帯電話番号", "090-1234-5678"), null);
  assert.equal(fieldError("phone", "携帯電話番号", ""), "携帯電話番号を入力してください。");
  assert.equal(
    fieldError("phone", "携帯電話番号", "03-1234-5678"),
    "携帯電話番号は、070・080・090 で始まる11桁の番号を入力してください。",
  );
});

test("確認コード: 全角数字を半角に直し、空白を除いてから確かめる", () => {
  assert.equal(normalizeField("code", "１２３ ４５６"), "123456");
  assert.equal(fieldError("code", "確認コード", "１２３ ４５６"), null);
  assert.equal(fieldError("code", "確認コード", ""), "確認コードを入力してください。");
  assert.equal(fieldError("code", "確認コード", "12345"), "確認コードは6桁の数字で入力してください。");
});

test("ユーザーネームは空白を整え、絵文字のまとまりを1文字で数える", () => {
  assert.equal(normalizeField("username", "　猫　 ！ "), "猫 ！");
  for (const value of ["あ", "👩‍👩‍👧‍👦".repeat(30), "猫 ☆"]) assert.equal(fieldError("username", "名前", value), null);
  for (const value of [
    "",
    "　",
    "\u200b\u200d",
    "\u3164",
    "\u0378", // 未割り当ての文字だけでは、見える名前にならない
    "\u0300",
    "a\n",
    "a\t",
    "a\u2028",
    "a\u202e",
    "a\u2066",
    "<",
    ">",
    "😀".repeat(31),
  ])
    assert.ok(fieldError("username", "名前", value), value);
});

test("LINEの名前から禁止文字を除いて絵文字の途中で切らない", () => {
  const end = "👩‍👩‍👧‍👦";
  const prefix = "猫".repeat(29);
  assert.equal(lineUsername(" <" + prefix + ">\n" + end + "犬"), prefix + end);
  assert.equal(lineUsername(prefix + " 犬"), prefix);
  assert.equal(lineUsername(" <\u200b>"), undefined);
  assert.equal(lineUsername(" ね　 こ "), "ね こ");
});

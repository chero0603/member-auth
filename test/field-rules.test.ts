// 画面での整形・検査（src/client/field-rules.client.js）と、サーバーでの整形・検査（src/domain/fields.ts）が、
// 同じ入力に同じ結果を返すこと。画面の規則はブラウザ用のスクリプトなので、node:vm で動かして globalThis に置いたものを使う
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { decision as test } from "./decision.ts";
import { runInNewContext } from "node:vm";
import { z } from "zod";
import { type FieldRule, fieldError, normalizeField } from "../src/domain/fields.ts";

const source = readFileSync(new URL("../src/client/field-rules.client.js", import.meta.url), "utf8");
const sandbox: Record<string, unknown> = {};
runInNewContext(source, sandbox);
const clientSchema = z.object({
  normalizeField: z.custom<(rule: FieldRule, value: string) => string>((v) => typeof v === "function"),
  fieldError: z.custom<(rule: FieldRule, label: string, value: string) => string | null>(
    (v) => typeof v === "function",
  ),
});
const client = clientSchema.parse(sandbox["memberAuthFields"]);

const INPUTS: Record<FieldRule, [label: string, values: string[]]> = {
  username: [
    "名前",
    [
      "",
      "　",
      "Ａ　 猫",
      "👩‍👩‍👧‍👦".repeat(30),
      "😀".repeat(31),
      "<",
      ">",
      "a\n",
      "a\u202e",
      "\u200b",
      "\ue000",
      "\u0600",
      "\ud800",
    ],
  ],
  name: ["姓", ["", " ", "山田", "  山田　 花子 ", "ＡＢＣ", "<b>", "a\u0007b", "あ".repeat(30), "あ".repeat(31)]],
  kana: [
    "セイ",
    ["", "やまだ", "ﾔﾏﾀﾞ", "ゔぃくとりあ", "ジョン・スミス", "メアリー　　アン", "山田", "yamada", "ア".repeat(31)],
  ],
  email: [
    "メールアドレス",
    ["", " Taro@Example.COM ", "ｔａｒｏ＠ｅｘａｍｐｌｅ．ｃｏｍ", "taro@example", "a b@example.com", "@example.com"],
  ],
  phone: [
    "携帯電話番号",
    [
      "",
      "09012345678",
      "090-1234-5678",
      "０９０ １２３４ ５６７８",
      "+81 (90) 1234 5678",
      "81 90 1234 5678",
      "03-1234-5678",
      "050-1234-5678",
      "abc",
    ],
  ],
  code: ["確認コード", ["", "123456", "１２３ ４５６", "12345", "1234567", "12a456"]],
};

const RULES: FieldRule[] = ["username", "name", "kana", "email", "phone", "code"];

test("画面とサーバーで、整形と誤りの文が同じになる", () => {
  for (const rule of RULES) {
    const [label, values] = INPUTS[rule];
    for (const value of values) {
      assert.equal(client.normalizeField(rule, value), normalizeField(rule, value), `${rule}: ${value} の整形`);
      assert.equal(client.fieldError(rule, label, value), fieldError(rule, label, value), `${rule}: ${value} の検査`);
    }
  }
});

test("Intl.Segmenter がないブラウザーでも既存の入力補助と名前の検査を続ける", () => {
  const old: Record<string, unknown> = { Intl: {} };
  runInNewContext(source, old);
  const rules = clientSchema.parse(old["memberAuthFields"]);
  assert.equal(rules.normalizeField("phone", "０９０-１２３４-５６７８"), "09012345678");
  assert.ok(rules.fieldError("email", "メール", "a"));
  assert.ok(rules.fieldError("username", "名前", "<猫>"));
  assert.equal(rules.fieldError("username", "名前", "👩‍👩‍👧‍👦".repeat(30)), null);
  assert.equal(rules.fieldError("username", "名前", "👩‍👩‍👧‍👦".repeat(31)), null);
});

test("ブラウザーが知らない文字（未割り当て）だけの名前は、画面では拒否せず送信時にサーバーが決める", () => {
  // 文字データが古いブラウザーには、新しく追加された文字（例: Unicode 15 の「𛄲」U+1B132）が未割り当てに見える。
  // 今の文字データで未割り当ての U+0378 は、そのブラウザーにとっての新しい文字と同じ扱いになる
  for (const value of ["͸", "猫͸"]) assert.equal(client.fieldError("username", "名前", value), null, value);
  assert.ok(fieldError("username", "名前", "͸"));
});

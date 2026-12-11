import assert from "node:assert/strict";
import { test } from "node:test";
import { formatPhone, formatPhoneOrNull, isJpMobileE164, maskPhone, normalizePhone } from "../src/domain/phone.ts";

test("携帯電話の番号を E.164 にそろえる（ハイフン・全角・+81 を受け付ける）", () => {
  assert.equal(normalizePhone("090-1234-5678"), "+819012345678");
  assert.equal(normalizePhone("０８０１２３４５６７８"), "+818012345678");
  assert.equal(normalizePhone("+81 70 1234 5678"), "+817012345678");
});

test("携帯電話以外の番号は受け付けない", () => {
  assert.equal(normalizePhone("03-1234-5678"), null);
  assert.equal(normalizePhone("090-1234-567"), null);
  assert.equal(isJpMobileE164("+81312345678"), false);
});

test("海外の番号・IP 電話（050）・フリーダイヤルには SMS を送らない（SMS ポンピング対策）", () => {
  assert.equal(normalizePhone("+1 415 555 0100"), null);
  assert.equal(normalizePhone("+44 7911 123456"), null);
  assert.equal(normalizePhone("050-1234-5678"), null);
  assert.equal(normalizePhone("0120-123-456"), null);
  assert.equal(normalizePhone("81 90 1234 5678"), "+819012345678", "先頭の + が無い 81 も日本の番号として扱う");
});

test("表示用に整え、伏せ字にする", () => {
  assert.equal(formatPhone("+819012345678"), "090-1234-5678");
  assert.match(maskPhone("+819012345678"), /^090-\*{4}-5678$/);
});

test("電話番号が未登録なら、表示用の形も無い", () => {
  assert.equal(formatPhoneOrNull(null), null);
  assert.equal(formatPhoneOrNull("+819012345678"), "090-1234-5678");
});

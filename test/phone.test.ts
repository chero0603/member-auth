// 電話番号の形（docs/rules.md「電話番号は日本の携帯電話番号（070・080・090）だけを受け付ける」）
import assert from "node:assert/strict";
import { decision as test } from "./decision.ts";
import { mobilePhone } from "../src/domain/fields.ts";
import { maskPhone } from "../src/domain/phone.ts";

test("携帯電話の番号を、ハイフンなしの 11 桁にそろえる（ハイフン・空白・括弧・全角数字・+81 を取り除く）", () => {
  assert.equal(mobilePhone("09012345678"), "09012345678");
  assert.equal(mobilePhone("090-1234-5678"), "09012345678");
  assert.equal(mobilePhone("０８０１２３４５６７８"), "08012345678");
  assert.equal(mobilePhone("０８０ ３３３３ ４４４４"), "08033334444");
  assert.equal(mobilePhone("(090) 1234 5678"), "09012345678");
  assert.equal(mobilePhone("+81 70 1234 5678"), "07012345678");
  assert.equal(mobilePhone("81 90 1234 5678"), "09012345678", "先頭の + が無い 81 も日本の番号として扱う");
});

test("携帯電話（070・080・090 で始まる 11 桁）以外の番号は受け付けない", () => {
  for (const input of [
    "",
    "03-1234-5678",
    "090-1234-567",
    "090-1234-56789",
    "050-1234-5678",
    "0120-123-456",
    "+1 415 555 0100",
    "+44 7911 123456",
    // ほかの国の番号は、国番号のあとが日本の携帯電話の番号と同じ並びでも受け付けない
    "+1 090 1234 5678",
    "82 90 1234 5678",
  ]) {
    assert.equal(mobilePhone(input), null, input);
  }
});

test("伏せた形は、先頭の 3 桁と末尾の 4 桁だけを出す", () => {
  assert.equal(maskPhone("09012345678"), "090****5678");
});

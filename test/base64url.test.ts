import assert from "node:assert/strict";
import { decision as test } from "./decision.ts";
import { fromBase64Url, toBase64Url } from "../src/domain/base64url.ts";

test("バイト列を、+ と / を - と _ に置き換えた、埋め草なしの base64url にし、元に戻せる", () => {
  // 埋め草が 2 文字・1 文字・なしになる長さと、+ と / が続けて出る値（RFC 4648 の表の 62・63 番）
  for (const [bytes, text] of [
    [[], ""],
    [[102], "Zg"],
    [[102, 111], "Zm8"],
    [[102, 111, 111], "Zm9v"],
    [[251, 239, 190, 255, 255, 255], "----____"],
  ] as const) {
    assert.equal(toBase64Url(new Uint8Array(bytes)), text);
    assert.deepEqual(fromBase64Url(text), new Uint8Array(bytes));
  }
});

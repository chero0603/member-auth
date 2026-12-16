import assert from "node:assert/strict";
import { decision as test } from "./decision.ts";
import { randomToken, sha256 } from "../src/domain/hash.ts";

test("SHA-256 の 16 進文字列を返す（元の値を保存しないためのもの）", async () => {
  // FIPS 180-2 の例
  assert.equal(await sha256("abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  assert.notEqual(await sha256("+819012345678"), await sha256("+819012345679"));
});

test("randomToken は 32 バイトの乱数を、Cookie にそのまま置ける base64url（埋め草なし、43 文字）で返す", () => {
  // 100 個・4300 文字あれば、置き換える前の + と / は必ず出る（出ない確率は e^-136 ほど）
  const tokens = Array.from({ length: 100 }, () => randomToken());
  for (const token of tokens) assert.match(token, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(new Set(tokens).size, tokens.length);
});

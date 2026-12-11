import assert from "node:assert/strict";
import { test } from "node:test";
import { sha256 } from "../src/domain/hash.ts";

test("SHA-256 の 16 進文字列を返す（元の値を保存しないためのもの）", async () => {
  // FIPS 180-2 の例
  assert.equal(await sha256("abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  assert.notEqual(await sha256("+819012345678"), await sha256("+819012345679"));
});

// Cookie に置く値の暗号化（src/domain/seal.ts）。中身は利用者にも読めず、書き換え・別の Cookie への付け替えでは読めない
import assert from "node:assert/strict";
import { decision as test } from "./decision.ts";
import { seal as encrypt, unseal } from "../src/domain/seal.ts";

// 正常な入力の暗号化は必ず成功する。Web Crypto は呼出し元のスタックがない例外を返すことがある。
const seal = (...args: Parameters<typeof encrypt>) =>
  encrypt(...args).catch((error: unknown) => assert.fail(String(error)));

const SECRET = "test-secret-value-0123456789abcdef";

test("暗号化した値は、同じ秘密と同じ名前で元に戻せ、中身は読めない", async () => {
  const value = JSON.stringify({ email: "taro@example.jp", phone: "09011112222" });
  const sealed = await seal(SECRET, "onboard", value);
  assert.equal(await unseal(SECRET, "onboard", sealed), value);
  for (const part of ["taro", "example", "09011112222"]) assert.ok(!sealed.includes(part), part);
  assert.match(sealed, /^[A-Za-z0-9_-]+$/, "Cookie にそのまま置ける文字だけ");
  assert.notEqual(await seal(SECRET, "onboard", value), sealed, "同じ値でも毎回違う");
});

test("書き換えた値・別の名前の Cookie・別の秘密・壊れた値は、読めない（null）", async () => {
  const sealed = await seal(SECRET, "otp_email", "taro@example.jp");
  assert.ok(sealed);
  const flipped = `${sealed.slice(0, -2)}${sealed.at(-2) === "A" ? "B" : "A"}${sealed.at(-1)}`;
  assert.equal(await unseal(SECRET, "otp_email", flipped), null, "書き換え");
  assert.equal(await unseal(SECRET, "email_change", sealed), null, "別の名前の Cookie");
  assert.equal(await unseal("another-secret-value-0123456789", "otp_email", sealed), null, "別の秘密");
  for (const broken of ["", "abc", "!!!", "taro@example.jp"]) {
    assert.equal(await unseal(SECRET, "otp_email", broken), null, broken);
  }
});

test("どの長さの値も、Cookie にそのまま置ける文字だけになり、元に戻せる", async ({ mock }) => {
  // 先頭が +/ になるバイト列で、base64url の両方の置換を必ず通す。
  let sequence = 0;
  mock.method(crypto, "getRandomValues", (bytes: Uint8Array) => bytes.fill(255).fill(251, 0, 1).fill(sequence++, -1));
  for (const value of ["", "a", "ab", "abc"]) {
    const sealed = await seal(SECRET, "onboard", value);
    assert.match(sealed, /^-_/);
    assert.match(sealed, /^[A-Za-z0-9_-]+$/, `${value.length} 文字`);
    assert.equal(await unseal(SECRET, "onboard", sealed), value);
  }
});

test("前に暗号化した値を読める（鍵の作り方を変えると、入力の途中の人の Cookie が読めなくなる）", async () => {
  assert.equal(
    await unseal(SECRET, "onboard", "951grIOfDKk0fHVIs5W86bAfj0fR3WQcl-X2hSHckj8o8HL089aDYrOWzw"),
    "taro@example.jp",
  );
});

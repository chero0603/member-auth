// 端末の識別 Cookie（src/http/member.ts の currentDeviceHash）。マイページが、この端末を見分けるのに使う
import assert from "node:assert/strict";
import { test } from "node:test";
import { Hono } from "hono";
import { sha256 } from "../src/domain/hash.ts";
import type { AppEnv } from "../src/http/context.ts";
import { currentDeviceHash } from "../src/http/member.ts";
import { appConfig } from "./helpers.ts";

/** Cookie を付けて開き、currentDeviceHash が返した値（無ければ "null"）を返す */
async function deviceHashFor(cookie: string, secure: boolean) {
  const app = new Hono<AppEnv>().get("/", async (c) => c.text(String(await currentDeviceHash(c))));
  const res = await app.request("/", { headers: { cookie } }, { config: appConfig({ secure }) });
  assert.equal(res.status, 200, "画面がエラーにならない");
  return res.text();
}

test("端末の Cookie の値（パーセントエンコードを戻したもの）のハッシュで端末を見分ける", async () => {
  assert.equal(await deviceHashFor("mdev=abc%2Bdef", false), await sha256("abc+def"));
  assert.equal(await deviceHashFor("other=1; __Host-mdev=abc", true), await sha256("abc"));
  assert.equal(await deviceHashFor("other=1", false), "null");
});

test("壊れた端末の Cookie（パーセントエンコードとして読めない）でも、エラーにせず、ほかの端末とは別のものとして扱う", async () => {
  assert.equal(await deviceHashFor("mdev=%E0%A4%A", false), await sha256("%E0%A4%A"));
  assert.equal(await deviceHashFor("__Host-mdev=%", true), await sha256("%"));
});

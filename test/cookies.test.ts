// アプリが置く Cookie の属性（docs/security.md「登録・認証の守り」(3)）。e2e は http で動くので、https の Secure はここで確かめる
import assert from "node:assert/strict";
import { test } from "node:test";
import { Hono } from "hono";
import { clearCookie, setCodeCookie } from "../src/http/code-cookies.ts";
import type { AppEnv } from "../src/http/context.ts";
import { cookieOptions, sealedCookies } from "../src/http/cookies.ts";
import { appConfig } from "./helpers.ts";

test("アプリが置く Cookie は HttpOnly・SameSite=Lax・Path=/ で、https では Secure を付ける", () => {
  assert.deepEqual(cookieOptions(appConfig({ secure: true }), 600), {
    httpOnly: true,
    secure: true,
    sameSite: "Lax",
    path: "/",
    maxAge: 600,
  });
  assert.deepEqual(cookieOptions(appConfig({ secure: false })), {
    httpOnly: true,
    secure: false,
    sameSite: "Lax",
    path: "/",
  });
});

test("確認コードの Cookie は、https では Secure を付けて置き、消すときも同じ属性を付ける（中身は読めない）", async () => {
  const app = new Hono<AppEnv>()
    .use(async (c, next) => {
      c.set("cookies", sealedCookies("cookie-test-secret-0123456789abcdef"));
      await next();
    })
    .post("/set", async (c) => {
      await setCodeCookie(c, "otp_email", "taro@example.jp");
      return c.text("ok");
    })
    .post("/clear", (c) => {
      clearCookie(c, "otp_email");
      return c.text("ok");
    });
  for (const path of ["/set", "/clear"]) {
    const res = await app.request(path, { method: "POST" }, { config: appConfig({ secure: true }) });
    const cookie = res.headers.get("set-cookie") ?? "";
    for (const attr of [/;\s*Secure/, /;\s*HttpOnly/, /;\s*SameSite=Lax/, /;\s*Path=\//]) {
      assert.match(cookie, attr, `${path}: ${String(attr)}`);
    }
    assert.ok(!decodeURIComponent(cookie).includes("taro@example.jp"), "中身は読めない");
  }
});

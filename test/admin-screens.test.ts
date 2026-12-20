// サービス管理者の画面（src/features/admin）のうち、ブラウザのパスキーが要らない部分。パスキーまで含む流れは e2e/12-admin-auth.mjs
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { type App, startApp } from "./app.ts";
import { lastCode } from "./flows.ts";

const ADMIN = "boss@example.jp";

/** 参加済みの管理者を置く */
function addAdmin({ db }: App, id: string, email: string) {
  const now = new Date().toISOString();
  db.prepare(
    'INSERT INTO "adminUser" ("id", "name", "email", "emailVerified", "createdAt", "updatedAt") VALUES (?, ?, ?, 1, ?, ?)',
  ).run(id, email, email, now, now);
}

/** メールのコードでログインし、パスキーまで確かめたことにする */
async function signedInAdmin(t: TestContext) {
  const app = startApp(t);
  addAdmin(app, "boss", ADMIN);
  const tab = app.browser();
  assert.equal((await tab.post("/admin/login", { email: ADMIN })).location, "/admin/login/code");
  await app.settle();
  assert.equal((await tab.post("/admin/login/verify", { otp: lastCode(app) })).location, "/admin/passkey");
  app.db.exec('UPDATE "adminSession" SET "passkeyVerified" = 1');
  return { app, tab };
}

test("ログインに使えない形のメールアドレスは招待しない", async (t) => {
  const { app, tab } = await signedInAdmin(t);
  const res = await tab.post("/admin/admins/invite", { email: "taro..1@example.jp" });
  assert.equal(res.status, 400);
  assert.match(res.text, /id="email-error">[^<]+</);
  assert.equal(app.db.prepare('SELECT 1 FROM "adminUser" WHERE "id" <> ?').all("boss").length, 0);
});

test("ほかの送り元がコードを何度も頼んでも、管理者は自分の端末からログインできる", async (t) => {
  const app = startApp(t);
  addAdmin(app, "boss", ADMIN);
  const other = app.browser();
  other.headers.set("cf-connecting-ip", "198.51.100.7");
  for (let i = 0; i < 6; i++) {
    await other.post("/admin/login", { email: ADMIN });
    app.db.exec('UPDATE "throttle" SET "lastAt" = "lastAt" - 200000');
  }
  assert.equal((await other.post("/admin/login", { email: ADMIN })).status, 400, "同じ送り元は上限で止める");
  const tab = app.browser();
  assert.equal((await tab.post("/admin/login", { email: ADMIN })).location, "/admin/login/code");
  await app.settle();
  assert.equal((await tab.post("/admin/login/verify", { otp: lastCode(app) })).location, "/admin/passkey");
});

test("Turnstile を設定していれば、確認が通らないとコードを送らない", async (t) => {
  const app = startApp(t, { config: { turnstileSiteKey: "site" }, secrets: { turnstileSecretKey: "secret" } });
  addAdmin(app, "boss", ADMIN);
  const answer = { success: false };
  t.mock.method(globalThis, "fetch", async () => Response.json(answer));
  const tab = app.browser();
  assert.match((await tab.get("/admin/login")).text, /class="cf-turnstile" data-sitekey="site"/);
  const form = { email: ADMIN, "cf-turnstile-response": "token" };
  assert.equal((await tab.post("/admin/login", form)).status, 400);
  await app.settle();
  assert.equal(app.mails().length, 0);
  answer.success = true;
  assert.equal((await tab.post("/admin/login", form)).location, "/admin/login/code");
});

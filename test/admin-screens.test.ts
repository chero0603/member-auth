// サービス管理者の画面（src/features/admin）のうち、ブラウザのパスキーが要らない部分。パスキーまで含む流れは e2e/12-admin-auth.mjs
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { type App, startApp } from "./app.ts";
import { lastCode } from "./flows.ts";

const ADMIN = "boss@example.jp";

/** パスキーの登録を待っている管理者を置く */
function addAdmin({ db }: App, id: string, email: string, registerBy = Date.now() + 60_000) {
  const now = new Date().toISOString();
  db.prepare(
    'INSERT INTO "adminUser" ("id", "name", "email", "emailVerified", "joinedBefore", "inviteExpiresAt", "createdAt", "updatedAt") VALUES (?, ?, ?, 1, 0, ?, ?, ?)',
  ).run(id, email, email, new Date(registerBy).toISOString(), now, now);
}

function addPasskey({ db }: App, userId: string) {
  db.prepare(
    'INSERT INTO "adminPasskey" ("id", "publicKey", "userId", "credentialID", "counter", "deviceType", "backedUp") VALUES (?, ?, ?, ?, 0, ?, 1)',
  ).run(`passkey-${userId}`, "k", userId, `credential-${userId}`, "multiDevice");
}

/** メールのコードで入ったあと、パスキーでログインしたことにする */
async function signedInAdmin(t: TestContext) {
  const app = startApp(t);
  addAdmin(app, "boss", ADMIN);
  const tab = app.browser();
  assert.equal((await tab.post("/admin/login", { email: ADMIN })).location, "/admin/login/code");
  await app.settle();
  assert.equal((await tab.post("/admin/login/verify", { otp: lastCode(app) })).location, "/admin/passkey");
  addPasskey(app, "boss");
  app.db.exec('UPDATE "adminSession" SET "passkeyId" = \'passkey-boss\'');
  return { app, tab };
}

test("ログインに使えない形のメールアドレスは招待しない", async (t) => {
  const { app, tab } = await signedInAdmin(t);
  const res = await tab.post("/admin/admins/invite", { email: "taro..1@example.jp" });
  assert.equal(res.status, 400);
  assert.match(res.text, /id="email-error">[^<]+</);
  assert.equal(app.db.prepare('SELECT 1 FROM "adminUser" WHERE "id" <> ?').all("boss").length, 0);
});

test("コードは、送り元を変えても、同じアドレスに 1 時間 5 通まで", async (t) => {
  const app = startApp(t);
  addAdmin(app, "boss", ADMIN);
  const replies = [];
  for (let i = 0; i < 6; i++) {
    const tab = app.browser();
    tab.headers.set("cf-connecting-ip", `198.51.100.${i}`);
    replies.push((await tab.post("/admin/login", { email: ADMIN })).status);
    app.db.exec('UPDATE "throttle" SET "lastAt" = "lastAt" - 200000');
  }
  await app.settle();
  assert.deepEqual(replies, [302, 302, 302, 302, 302, 400]);
  assert.equal(app.mails().length, 5);
});

test("パスキーを登録した管理者には、応答は同じままコードを送らず、先に届いたコードも使えない", async (t) => {
  const app = startApp(t);
  addAdmin(app, "boss", ADMIN);
  const tab = app.browser();
  await tab.post("/admin/login", { email: ADMIN });
  await app.settle();
  const otp = lastCode(app);
  addPasskey(app, "boss");
  assert.equal((await tab.post("/admin/login/verify", { otp })).status, 400);
  app.db.exec('DELETE FROM "throttle"');
  assert.equal((await tab.post("/admin/login", { email: ADMIN })).location, "/admin/login/code");
  await app.settle();
  assert.equal(app.mails().length, 1);
  assert.equal(app.db.prepare('SELECT 1 FROM "adminSession"').all().length, 0);
});

test("メールを確かめた人でも、登録の期限を過ぎたら、応答は同じままコードを送らず、届いていたコードも使えない", async (t) => {
  const app = startApp(t);
  addAdmin(app, "boss", ADMIN);
  const tab = app.browser();
  await tab.post("/admin/login", { email: ADMIN });
  await app.settle();
  app.db.prepare('UPDATE "adminUser" SET "inviteExpiresAt" = ?').run(new Date(Date.now() - 1).toISOString());
  assert.equal((await tab.post("/admin/login/verify", { otp: lastCode(app) })).status, 400);
  app.db.exec('DELETE FROM "throttle"');
  assert.equal((await tab.post("/admin/login", { email: ADMIN })).location, "/admin/login/code");
  await app.settle();
  assert.equal(app.mails().length, 1);
});

test("コードだけで入った人は、パスキーが登録されたら、登録の画面にも API にも進めない", async (t) => {
  const app = startApp(t);
  addAdmin(app, "boss", ADMIN);
  const tab = app.browser();
  await tab.post("/admin/login", { email: ADMIN });
  await app.settle();
  await tab.post("/admin/login/verify", { otp: lastCode(app) });
  assert.equal((await tab.get("/admin")).location, "/admin/passkey");
  assert.equal((await tab.get("/admin/passkey")).status, 200);
  const register = { response: {}, createSession: true };
  assert.equal((await tab.json("/admin/api/auth/passkey/verify-registration", register)).status, 403);
  addPasskey(app, "boss");
  assert.equal((await tab.get("/admin/passkey")).location, "/admin/login");
  assert.equal((await tab.get("/admin/api/auth/passkey/generate-register-options")).status, 403);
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

test("会員の連絡先の修正は、通知を送信待ちに入れられなければ行わない（知らせの届かない書き換えを残さない）", async (t) => {
  const { app, tab } = await signedInAdmin(t);
  const now = new Date().toISOString();
  app.db
    .prepare(
      'INSERT INTO "user" ("id", "name", "email", "emailVerified", "createdAt", "updatedAt", "phoneNumber") VALUES (?, ?, ?, 1, ?, ?, ?)',
    )
    .run("m1", "", "taro@example.jp", now, now, "09011112222");
  // 送信待ちへの書き込みだけを失敗させる（batch の途中でも効くよう、DB のトリガーで止める）
  app.db.exec(
    `CREATE TRIGGER "fail_outbox" BEFORE INSERT ON "mailOutbox" BEGIN SELECT RAISE(ABORT, '送信待ちの保存の障害'); END`,
  );
  const reason = { reason: "問い合わせ 1", phoneReason: "問い合わせ 2" };
  for (const path of ["/admin/members/m1/email", "/admin/members/m1/phone/remove"])
    assert.notEqual(
      (await tab.post(path, { email: "taro.new@example.jp", ...reason })).location?.includes("done=email"),
      true,
    );
  const row = app.db.prepare('SELECT "email", "phoneNumber" FROM "user" WHERE "id" = ?').get("m1");
  assert.deepEqual({ ...row }, { email: "taro@example.jp", phoneNumber: "09011112222" });
  assert.equal(app.db.prepare('SELECT 1 FROM "auditLog"').all().length, 0, "行わなかった操作は記録しない");
});

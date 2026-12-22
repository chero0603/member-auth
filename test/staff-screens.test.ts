// 事業者スタッフの画面（src/features/staff）のうち、DB の障害を起こして確かめる部分。役割ごとの可否や事業者をまたぐ操作は e2e/14-staff.mjs
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { startApp } from "./app.ts";
import { lastCode } from "./flows.ts";

const OWNER = "owner@example.jp";
const NEWCOMER = "new@example.jp";

/** 事業者 t1 の代表者 s1 として、メールのコードでログインする */
async function signedInOwner(t: TestContext) {
  const app = startApp(t);
  const now = new Date().toISOString();
  app.db
    .prepare('INSERT INTO "tenant" ("id", "name", "slug", "createdAt") VALUES (?, ?, ?, ?)')
    .run("t1", "うみ", "t1", now);
  app.db
    .prepare(
      'INSERT INTO "staffUser" ("id", "name", "email", "emailVerified", "createdAt", "updatedAt") VALUES (?, ?, ?, 1, ?, ?)',
    )
    .run("s1", "", OWNER, now, now);
  app.db
    .prepare(
      'INSERT INTO "tenantMember" ("id", "organizationId", "userId", "role", "createdAt") VALUES (?, ?, ?, ?, ?)',
    )
    .run("m1", "t1", "s1", "owner", now);
  const tab = app.browser();
  assert.equal((await tab.post("/staff/login", { email: OWNER })).location, "/staff/login/code");
  await app.settle();
  assert.equal((await tab.post("/staff/login/verify", { otp: lastCode(app) })).location, "/staff");
  return { app, tab };
}

test("ログイン画面の「会員の方はこちら」は、会員のログイン画面を開く", async (t) => {
  const tab = startApp(t).browser();
  const href = /会員の方は<a href="([^"]+)">こちら<\/a>/.exec((await tab.get("/staff/login")).text)?.[1];
  const page = await tab.get(href ?? assert.fail("会員のログイン画面へのリンクが無い"));
  assert.equal(page.status, 200);
  assert.match(page.text, /<h1>ログイン・会員登録<\/h1>/);
});

test("操作の記録の書き込みが失敗しても、作った招待のメールは送る（招待はあるのにメールが届かない状態にしない）", async (t) => {
  const { app, tab } = await signedInOwner(t);
  app.hook.before = (sql) => {
    if (/INSERT INTO "auditLog"/i.test(sql)) throw new Error("記録の書き込みの障害");
  };
  await tab.post("/staff/t/t1/invite", { email: NEWCOMER, role: "member" }).catch(() => undefined);
  await app.settle();
  assert.equal(app.db.prepare('SELECT 1 FROM "tenantInvitation" WHERE "email" = ?').all(NEWCOMER).length, 1);
  assert.ok(
    app.mails().some((m) => m.to === NEWCOMER && /事業者の担当者への招待/.test(m.subject)),
    "招待のメールが送られている",
  );
});

test("スタッフの操作は、スタッフの操作として、対象の種類と端末名つきで記録する", async (t) => {
  const { app, tab } = await signedInOwner(t);
  tab.headers.set(
    "user-agent",
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1",
  );
  assert.equal((await tab.post("/staff/t/t1/invite", { email: NEWCOMER, role: "member" })).status, 302);
  await app.settle();
  const invitation = app.db.prepare('SELECT "id" FROM "tenantInvitation" WHERE "email" = ?').get(NEWCOMER);
  assert.deepEqual(
    {
      ...app.db
        .prepare('SELECT "actorId", "actorType", "action", "targetType", "targetId", "device" FROM "auditLog"')
        .get(),
    },
    {
      actorId: "s1",
      actorType: "staff",
      action: "staff.invite",
      targetType: "invitation",
      targetId: invitation?.["id"],
      device: "iPhone・Safari",
    },
  );
});

// 事業者スタッフの画面（src/features/staff）のうち、DB の障害を起こして確かめる部分。役割ごとの可否や事業者をまたぐ操作は e2e/14-staff.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import { startApp } from "./app.ts";
import { lastCode } from "./flows.ts";

const OWNER = "owner@example.jp";
const NEWCOMER = "new@example.jp";

test("操作の記録の書き込みが失敗しても、作った招待のメールは送る（招待はあるのにメールが届かない状態にしない）", async (t) => {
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

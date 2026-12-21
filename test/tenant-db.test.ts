// 事業者の D1 の操作と、操作の記録（src/infra/db/tenants.ts）
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Actor } from "../src/domain/audit.ts";
import { membershipStore, tenantStore } from "../src/infra/db/tenants.ts";
import { memoryD1 } from "./d1.ts";
import { T0 } from "./helpers.ts";

const NOW = new Date(T0);
const DAY = 24 * 60 * 60 * 1000;
const A1: Actor = { type: "admin", id: "a1", device: "Mac・Chrome" };

/** 事業者 t1（スタッフ s1 が代表者）がある DB */
function tenants() {
  const { db, binding } = memoryD1();
  const iso = NOW.toISOString();
  db.prepare('INSERT INTO "tenant" ("id", "name", "slug", "createdAt") VALUES (?, ?, ?, ?)').run(
    "t1",
    "さくら",
    "t1",
    iso,
  );
  db.prepare(
    'INSERT INTO "staffUser" ("id", "name", "email", "emailVerified", "createdAt", "updatedAt") VALUES (?, ?, ?, 1, ?, ?)',
  ).run("s1", "", "s1@example.jp", iso, iso);
  db.prepare(
    'INSERT INTO "tenantMember" ("id", "organizationId", "userId", "role", "createdAt") VALUES (?, ?, ?, ?, ?)',
  ).run("m1", "t1", "s1", "owner", iso);
  const logs = () =>
    db
      .prepare('SELECT "actorId", "action", "targetId" FROM "auditLog" ORDER BY rowid')
      .all()
      .map((r) => Object.values(r).join(" "));
  const invitations = () =>
    db
      .prepare('SELECT "email", "status", "role", "inviterId" FROM "tenantInvitation" ORDER BY rowid')
      .all()
      .map((r) => Object.values(r).join(" "));
  return { db, store: tenantStore(binding), memberships: membershipStore(binding), logs, invitations };
}

test("作成: 事業者を作り、記録する", async () => {
  const { db, store, logs } = tenants();
  const id = await store.create("みどり", A1, NOW);
  assert.deepEqual(
    (await store.list()).map((t) => t.name),
    ["みどり", "さくら"],
  );
  assert.equal((await store.find(id))?.name, "みどり");
  assert.deepEqual(logs(), [`a1 tenant.create ${id}`]);
  assert.deepEqual(
    { ...db.prepare('SELECT "actorType", "targetType", "device" FROM "auditLog"').get() },
    { actorType: "admin", targetType: "tenant", device: "Mac・Chrome" },
  );
});

test("招待: 代表者として 7 日間の招待を作り、同じ人の前の招待は使えなくする", async () => {
  const { store, invitations, logs } = tenants();
  assert.equal(await store.invite("t1", "new@example.jp", A1, NOW), true);
  assert.equal(await store.invite("t1", "new@example.jp", A1, NOW), true);
  assert.deepEqual(invitations(), ["new@example.jp canceled owner ", "new@example.jp pending owner "]);
  const found = await store.find("t1");
  assert.deepEqual(
    found?.invitations.map((i) => i.expiresAt.getTime()),
    [T0 + 7 * DAY, T0 + 7 * DAY],
  );
  assert.deepEqual(logs(), ["a1 tenant.invite t1", "a1 tenant.invite t1"]);
});

test("招待: 停止中の事業者・所属済みの人・無い事業者には何もせず、記録もしない", async () => {
  const { store, invitations, logs } = tenants();
  await store.invite("t1", "new@example.jp", A1, NOW);
  assert.equal(await store.invite("t1", "s1@example.jp", A1, NOW), false);
  assert.equal(await store.invite("none", "x@example.jp", A1, NOW), false);
  await store.setDisabled("t1", true, A1, NOW);
  assert.equal(await store.invite("t1", "new@example.jp", A1, NOW), false);
  assert.deepEqual(invitations(), ["new@example.jp pending owner "], "前の招待も取り消さない");
  assert.deepEqual(logs(), ["a1 tenant.invite t1", "a1 tenant.disable t1"]);
});

test("招待の取り消し: 参加待ちだけを取り消し、ほかの事業者の招待は取り消さない", async () => {
  const { db, store, logs } = tenants();
  await store.invite("t1", "new@example.jp", A1, NOW);
  const id = String(db.prepare('SELECT "id" FROM "tenantInvitation"').get()?.["id"]);
  assert.equal(await store.cancelInvite("t2", id, A1, NOW), false);
  assert.equal(await store.cancelInvite("t1", id, A1, NOW), true);
  assert.equal(await store.cancelInvite("t1", id, A1, NOW), false, "取り消し済み");
  assert.deepEqual(logs(), ["a1 tenant.invite t1", "a1 tenant.cancel_invite t1"]);
});

test("停止と再開: 状態が変わるときだけ変えて記録する", async () => {
  const { store, logs } = tenants();
  assert.equal(await store.setDisabled("t1", false, A1, NOW), false, "利用中は再開しない");
  assert.equal(await store.setDisabled("t1", true, A1, NOW), true);
  assert.equal((await store.find("t1"))?.disabledAt?.getTime(), T0);
  assert.equal(await store.setDisabled("t1", true, A1, NOW), false, "停止済み");
  assert.equal(await store.setDisabled("t1", false, A1, NOW), true);
  assert.equal((await store.find("t1"))?.disabledAt, null);
  assert.deepEqual(logs(), ["a1 tenant.disable t1", "a1 tenant.enable t1"]);
});

test("コードを使えるのは、スタッフのアカウントがある人と、停止されていない事業者の期限内の招待がある人だけ", async () => {
  const { store, memberships } = tenants();
  await store.invite("t1", "new@example.jp", A1, NOW);
  const at = (ms: number) => new Date(T0 + ms);
  assert.equal(await memberships.canUseCode("s1@example.jp", at(0)), true);
  assert.equal(await memberships.canUseCode("new@example.jp", at(7 * DAY - 1)), true);
  assert.equal(await memberships.canUseCode("new@example.jp", at(7 * DAY)), false, "期限切れ");
  assert.equal(await memberships.canUseCode("other@example.jp", at(0)), false);
  await store.setDisabled("t1", true, A1, NOW);
  assert.equal(await memberships.canUseCode("new@example.jp", at(0)), false, "停止中の事業者の招待");
  assert.equal(await memberships.canUseCode("s1@example.jp", at(0)), true, "アカウントのある人");
  await store.setDisabled("t1", false, A1, NOW);
  const { invitations } = await memberships.forStaff("none", "new@example.jp", at(0));
  assert.equal(await store.cancelInvite("t1", invitations[0]?.id ?? "", A1, NOW), true);
  assert.equal(await memberships.canUseCode("new@example.jp", at(0)), false, "取り消し済み");
});

test("スタッフの所属先と参加できる招待。ほかの事業者の所属は返さない", async () => {
  const { store, memberships } = tenants();
  const t2 = await store.create("みどり", A1, NOW);
  await store.invite(t2, "s1@example.jp", A1, NOW);
  const mine = await memberships.forStaff("s1", "s1@example.jp", NOW);
  assert.deepEqual(
    mine.tenants.map((t) => [t.id, t.role, t.disabledAt]),
    [["t1", "owner", null]],
  );
  assert.deepEqual(
    mine.invitations.map((i) => i.name),
    ["みどり"],
  );
  assert.equal((await memberships.membership("s1", "t1"))?.role, "owner");
  assert.equal(await memberships.membership("s1", t2), null);
});

test("最後の代表者は、DB でも解除・ほかの役割への変更を断る。代表者がほかにいれば変えられる", () => {
  const { db } = tenants();
  const iso = NOW.toISOString();
  assert.throws(() => db.prepare(`UPDATE "tenantMember" SET "role" = 'admin' WHERE "id" = 'm1'`).run(), /last owner/);
  assert.throws(() => db.prepare(`DELETE FROM "tenantMember" WHERE "id" = 'm1'`).run(), /last owner/);
  db.prepare(
    'INSERT INTO "staffUser" ("id", "name", "email", "emailVerified", "createdAt", "updatedAt") VALUES (?, ?, ?, 1, ?, ?)',
  ).run("s2", "", "s2@example.jp", iso, iso);
  db.prepare(
    'INSERT INTO "tenantMember" ("id", "organizationId", "userId", "role", "createdAt") VALUES (?, ?, ?, ?, ?)',
  ).run("m2", "t1", "s2", "owner", iso);
  db.prepare(`UPDATE "tenantMember" SET "role" = 'admin' WHERE "id" = 'm1'`).run();
  assert.throws(() => db.prepare(`DELETE FROM "tenantMember" WHERE "id" = 'm2'`).run(), /last owner/);
  db.prepare(`DELETE FROM "tenantMember" WHERE "id" = 'm1'`).run();
});

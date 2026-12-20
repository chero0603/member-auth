// サービス管理者の D1 の操作と、操作の記録（src/infra/db/admins.ts・audit-log.ts）
import assert from "node:assert/strict";
import { test } from "node:test";
import { adminStatus } from "../src/domain/admin.ts";
import { adminStore } from "../src/infra/db/admins.ts";
import { auditLogStore } from "../src/infra/db/audit-log.ts";
import { cleanup } from "../src/infra/db/cleanup.ts";
import { memoryD1 } from "./d1.ts";
import { T0 } from "./helpers.ts";

const NOW = new Date(T0);
const DAY = 24 * 60 * 60 * 1000;
const MINUTE = 60_000;

/** 参加済みの管理者 a1・a2（それぞれログイン中で、パスキーがある）がいる DB */
function admins() {
  const { db, hook, binding } = memoryD1();
  const iso = NOW.toISOString();
  for (const id of ["a1", "a2"]) {
    db.prepare(
      'INSERT INTO "adminUser" ("id", "name", "email", "emailVerified", "createdAt", "updatedAt") VALUES (?, ?, ?, 1, ?, ?)',
    ).run(id, "", `${id}@example.jp`, iso, iso);
    db.prepare(
      'INSERT INTO "adminSession" ("id", "expiresAt", "token", "createdAt", "updatedAt", "userId", "passkeyVerified") VALUES (?, ?, ?, ?, ?, ?, 1)',
    ).run(id, new Date(T0 + DAY).toISOString(), id, iso, iso, id);
    db.prepare(
      'INSERT INTO "adminPasskey" ("id", "publicKey", "userId", "credentialID", "counter", "deviceType", "backedUp") VALUES (?, ?, ?, ?, 0, ?, 1)',
    ).run(id, "k", id, id, "multiDevice");
  }
  const ids = (table: string) =>
    db
      .prepare(`SELECT "userId" FROM "${table}" ORDER BY "userId"`)
      .all()
      .map((r) => r["userId"]);
  const logs = () =>
    db
      .prepare('SELECT "actorId", "action", "targetId" FROM "auditLog" ORDER BY rowid')
      .all()
      .map((r) => Object.values(r).join(" "));
  return { db, hook, binding, store: adminStore(binding), ids, logs };
}

test("停止: ログイン状態とパスキーを消して記録する。最後の有効な管理者は停止せず、何も消さず、記録もしない", async () => {
  const { store, ids, logs } = admins();
  await store.invite("new@example.jp", "a1", NOW);
  assert.equal(await store.disable("a2", "a1", NOW), true);
  assert.deepEqual([ids("adminSession"), ids("adminPasskey")], [["a1"], ["a1"]]);
  // 招待中の人は、まだ有効な管理者に数えない
  assert.equal(await store.disable("a1", "a1", NOW), false);
  assert.equal(await store.disable("a2", "a1", NOW), false, "停止済み");
  assert.deepEqual([ids("adminSession"), ids("adminPasskey")], [["a1"], ["a1"]]);
  assert.deepEqual(logs().slice(1), ["a1 admin.disable a2"]);
});

test("招待: 新しい人・招待中・停止中は招待でき、参加済みなら変えず、記録もしない", async () => {
  const { store, logs } = admins();
  assert.equal(await store.invite("a2@example.jp", "a1", NOW), false);
  assert.deepEqual(logs(), []);
  assert.equal(await store.invite("new@example.jp", "a1", NOW), true);
  const invited = await store.findByEmail("new@example.jp");
  assert.ok(invited);
  assert.equal(invited.inviteExpiresAt?.getTime(), T0 + 7 * DAY);
  assert.equal(await store.invite("new@example.jp", "a1", new Date(T0 + DAY)), true);
  assert.equal((await store.findByEmail("new@example.jp"))?.inviteExpiresAt?.getTime(), T0 + 8 * DAY);
  await store.disable("a2", "a1", NOW);
  assert.equal(await store.invite("a2@example.jp", "a1", NOW), true);
  const again = await store.findByEmail("a2@example.jp");
  assert.ok(again);
  assert.equal(adminStatus(again, T0), "invited");
  assert.deepEqual(logs(), [
    `a1 admin.invite ${invited.id}`,
    `a1 admin.invite ${invited.id}`,
    "a1 admin.disable a2",
    "a1 admin.invite a2",
  ]);
});

test("招待の取り消しは参加前だけ。パスキーのやり直しは、ほかの管理者に対してだけ", async () => {
  const { store, ids, logs } = admins();
  assert.equal(await store.cancelInvite("a2", "a1", NOW), false);
  assert.equal(await store.resetPasskey("a1", "a1", NOW), false);
  assert.deepEqual([ids("adminSession"), ids("adminPasskey"), logs()], [["a1", "a2"], ["a1", "a2"], []]);
  assert.equal(await store.resetPasskey("a2", "a1", NOW), true);
  assert.deepEqual([ids("adminSession"), ids("adminPasskey")], [["a1"], ["a1"]]);
  assert.equal(await store.passkeyCount("a2"), 0);
  assert.equal(await store.passkeyCount("a1"), 1);
  assert.equal((await store.list()).length, 2);
});

test("操作の記録は新しい順に 50 件ずつ返し、1 年を過ぎたものは掃除で消す", async () => {
  const { binding, db } = admins();
  const add = db.prepare('INSERT INTO "auditLog" VALUES (?, ?, ?, ?, ?)');
  for (let i = 0; i < 51; i++)
    add.run(`l${i}`, "a1", "admin.invite", `t${i}`, new Date(Date.now() - i * MINUTE).toISOString());
  add.run("gone", "left", "old.action", "t", new Date(Date.now() - 364 * DAY).toISOString());
  add.run("old", "a1", "admin.invite", "t", new Date(Date.now() - 366 * DAY).toISOString());
  await cleanup(binding);
  const log = auditLogStore(binding);
  const first = await log.list(1);
  assert.deepEqual([first.entries.length, first.hasNext], [50, true]);
  const top = first.entries[0];
  assert.deepEqual([top?.actor, top?.action, top?.targetId], ["a1@example.jp", "管理者を招待", "t0"]);
  const second = await log.list(2);
  assert.equal(second.hasNext, false);
  // 今は無い管理者・操作でも、記録した値のまま出す
  assert.deepEqual(
    second.entries.map((e) => [e.actor, e.action, e.targetId]),
    [
      ["a1@example.jp", "管理者を招待", "t50"],
      ["left", "old.action", "t"],
    ],
  );
});

test("パスキーの無い管理者にやり直しを頼んでも、操作できたことと、ログアウトと、記録が食い違わない", async () => {
  const { store, db, ids, logs } = admins();
  db.exec(`DELETE FROM "adminPasskey" WHERE "userId" = 'a2'`);
  assert.equal(await store.resetPasskey("a2", "a1", NOW), true);
  assert.deepEqual([ids("adminSession"), logs()], [["a1"], ["a1 admin.reset_passkey a2"]]);
  assert.equal(await store.resetPasskey("none", "a1", NOW), false);
});

test("招待の取り消し: 操作の記録がある管理者は、招待し直してから取り消しても残り、誰の操作かが分かる", async () => {
  const { store, binding } = admins();
  await store.invite("new@example.jp", "a2", NOW);
  const invited = await store.findByEmail("new@example.jp");
  assert.ok(invited);
  assert.equal(await store.cancelInvite(invited.id, "a1", NOW), true);
  assert.equal(await store.findByEmail("new@example.jp"), null, "何もしていない人は消す");

  await store.disable("a2", "a1", NOW);
  await store.invite("a2@example.jp", "a1", NOW);
  assert.equal(await store.cancelInvite("a2", "a1", NOW), true);
  const cancelled = await store.findByEmail("a2@example.jp");
  assert.ok(cancelled);
  assert.equal(adminStatus(cancelled, T0), "disabled");
  const { entries } = await auditLogStore(binding).list(1);
  assert.ok(entries.some((e) => e.actor === "a2@example.jp"));
});

test("同じ人の招待が同時に 2 回届いても、どちらも受け付け、同じ 1 人の招待として記録する", async () => {
  const { store, hook, logs } = admins();
  let other: boolean | undefined;
  // 1 回目が書き込む直前に、2 回目の招待を終わらせる
  hook.before = async (sql) => {
    if (sql !== "BEGIN") return;
    hook.before = () => {};
    other = await store.invite("new@example.jp", "a2", NOW);
  };
  assert.deepEqual([await store.invite("new@example.jp", "a1", NOW), other], [true, true]);
  const id = (await store.findByEmail("new@example.jp"))?.id;
  assert.deepEqual(logs(), [`a2 admin.invite ${id}`, `a1 admin.invite ${id}`]);
});

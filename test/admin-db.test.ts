// サービス管理者の D1 の操作と、操作の記録（src/infra/db/admins.ts・audit-log.ts）
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { adminStatus } from "../src/domain/admin.ts";
import { AUDIT_ACTIONS, type Actor } from "../src/domain/audit.ts";
import { adminStore } from "../src/infra/db/admins.ts";
import { auditLogStore } from "../src/infra/db/audit-log.ts";
import { cleanup } from "../src/infra/db/cleanup.ts";
import { memoryD1 } from "./d1.ts";
import { T0 } from "./helpers.ts";

const NOW = new Date(T0);
const DAY = 24 * 60 * 60 * 1000;
const MINUTE = 60_000;
const A1: Actor = { type: "admin", id: "a1", device: "Mac・Chrome" };
const A2: Actor = { ...A1, id: "a2" };

/** 操作ごとの対象の種類（#378 の完了条件。招待の取り消しなど、対象の ID が招待のものは invitation） */
const TARGETS: Record<string, string> = {
  "admin.invite": "admin",
  "admin.cancel_invite": "admin",
  "admin.disable": "admin",
  "admin.reset_passkey": "admin",
  "tenant.create": "tenant",
  "tenant.invite": "tenant",
  "tenant.cancel_invite": "tenant",
  "tenant.disable": "tenant",
  "tenant.enable": "tenant",
  "staff.invite": "invitation",
  "staff.cancel_invite": "invitation",
  "staff.change_role": "staff",
  "staff.remove": "staff",
  "member.change_email": "member",
  "member.remove_phone": "member",
  "member.suspend": "member",
  "member.resume": "member",
  "account.sign_in": "member",
  "account.sign_out": "member",
  "account.sign_out_others": "member",
  "account.change_email": "member",
  "account.change_phone": "member",
  "account.add_passkey": "member",
  "account.remove_passkey": "member",
  "account.link_line": "member",
  "account.link_google": "member",
  "account.unlink_line": "member",
  "account.unlink_google": "member",
  "account.delete": "member",
};
/** #379 より前からある、管理者とスタッフの操作（古い Worker が書く） */
const ADMIN_ACTIONS = Object.keys(TARGETS).filter((action) => !action.startsWith("account."));

/** 参加済みの管理者 a1・a2（それぞれログイン中で、パスキーがある）がいる DB */
function admins() {
  const { db, hook, binding } = memoryD1();
  const iso = NOW.toISOString();
  for (const id of ["a1", "a2"]) {
    db.prepare(
      'INSERT INTO "adminUser" ("id", "name", "email", "emailVerified", "joinedBefore", "createdAt", "updatedAt") VALUES (?, ?, ?, 1, 0, ?, ?)',
    ).run(id, "", `${id}@example.jp`, iso, iso);
    db.prepare(
      'INSERT INTO "adminPasskey" ("id", "publicKey", "userId", "credentialID", "counter", "deviceType", "backedUp") VALUES (?, ?, ?, ?, 0, ?, 1)',
    ).run(id, "k", id, id, "multiDevice");
    db.prepare(
      'INSERT INTO "adminSession" ("id", "expiresAt", "token", "createdAt", "updatedAt", "userId", "passkeyId") VALUES (?, ?, ?, ?, ?, ?, ?)',
    ).run(id, new Date(T0 + DAY).toISOString(), id, iso, iso, id, id);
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
  await store.invite("new@example.jp", A1, NOW);
  assert.equal(await store.disable("a2", A1, NOW), true);
  assert.deepEqual([ids("adminSession"), ids("adminPasskey")], [["a1"], ["a1"]]);
  // 招待中の人は、まだ有効な管理者に数えない
  assert.equal(await store.disable("a1", A1, NOW), false);
  assert.equal(await store.disable("a2", A1, NOW), false, "停止済み");
  assert.deepEqual([ids("adminSession"), ids("adminPasskey")], [["a1"], ["a1"]]);
  assert.deepEqual(logs().slice(1), ["a1 admin.disable a2"]);
});

test("招待: 新しい人・招待中・停止中は招待でき、参加済みなら変えず、記録もしない", async () => {
  const { store, logs } = admins();
  assert.equal(await store.invite("a2@example.jp", A1, NOW), false);
  assert.deepEqual(logs(), []);
  assert.equal(await store.invite("new@example.jp", A1, NOW), true);
  const invited = await store.findByEmail("new@example.jp");
  assert.ok(invited);
  assert.equal(invited.inviteExpiresAt?.getTime(), T0 + 7 * DAY);
  assert.equal(await store.invite("new@example.jp", A1, new Date(T0 + DAY)), true);
  assert.equal((await store.findByEmail("new@example.jp"))?.inviteExpiresAt?.getTime(), T0 + 8 * DAY);
  await store.disable("a2", A1, NOW);
  assert.equal(await store.invite("a2@example.jp", A1, NOW), true);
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
  assert.equal(await store.cancelInvite("a2", A1, NOW), false);
  assert.equal(await store.resetPasskey("a1", A1, NOW), false);
  assert.deepEqual([ids("adminSession"), ids("adminPasskey"), logs()], [["a1", "a2"], ["a1", "a2"], []]);
  assert.equal(await store.resetPasskey("a2", A1, NOW), true);
  assert.deepEqual([ids("adminSession"), ids("adminPasskey")], [["a1"], ["a1"]]);
  assert.deepEqual([await store.hasPasskey("a2"), await store.hasPasskey("a1")], [false, true]);
  assert.equal((await store.list()).length, 2);
});

test("操作の記録は新しい順に 50 件ずつ返し、1 年を過ぎたものは掃除で消す", async () => {
  const { binding, db } = admins();
  const add = db.prepare(
    'INSERT INTO "auditLog" ("id", "actorId", "action", "targetId", "createdAt") VALUES (?, ?, ?, ?, ?)',
  );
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

test("パスキーのやり直しのあとは、7 日以内に登録しなければ、もう一度招待が要る", async () => {
  const { store, ids, logs } = admins();
  const status = async (at: number) => {
    const a2 = await store.findByEmail("a2@example.jp");
    return a2 && adminStatus(a2, at);
  };
  assert.equal(await status(T0), "active");
  assert.equal(await store.resetPasskey("a2", A1, NOW), true);
  assert.deepEqual([await status(T0 + 7 * DAY - 1), await status(T0 + 7 * DAY)], ["invited", "expired"]);
  // 登録を待っているあいだは、有効な管理者に数えない
  assert.equal(await store.disable("a1", A2, NOW), false);
  // パスキーが無ければ、やり直しは何もしない
  assert.equal(await store.resetPasskey("a2", A1, NOW), false);
  assert.equal(await store.resetPasskey("none", A1, NOW), false);
  assert.deepEqual([ids("adminSession"), logs()], [["a1"], ["a1 admin.reset_passkey a2"]]);

  assert.equal(await store.invite("a2@example.jp", A1, new Date(T0 + 8 * DAY)), true);
  assert.equal(await status(T0 + 9 * DAY), "invited");
  // 前に管理者だったので、取り消すと停止中になる
  assert.equal(await store.cancelInvite("a2", A1, NOW), true);
  assert.equal(await status(T0), "disabled");
});

test("2 人の管理者が同時に互いのパスキーをやり直しても、1 人は有効なまま残る", async () => {
  const { store, hook, ids, logs } = admins();
  let other: boolean | undefined;
  // 1 回目が書き込む直前に、相手からのやり直しを終わらせる
  hook.before = async (sql) => {
    if (sql !== "BEGIN") return;
    hook.before = () => {};
    other = await store.resetPasskey("a1", A2, NOW);
  };
  assert.deepEqual([await store.resetPasskey("a2", A1, NOW), other], [false, true]);
  assert.deepEqual([ids("adminSession"), ids("adminPasskey")], [["a2"], ["a2"]]);
  assert.deepEqual(logs(), ["a2 admin.reset_passkey a1"]);
});

test("停止中の人にパスキーが残っていても、招待し直したら、登録からやり直す", async () => {
  const { store, db, ids } = admins();
  // 停止と重なった登録の後始末が、障害で動かなかったとき
  db.exec(`UPDATE "adminUser" SET "disabledAt" = '${NOW.toISOString()}' WHERE "id" = 'a2'`);
  assert.equal(await store.invite("a2@example.jp", A1, NOW), true);
  const invited = await store.findByEmail("a2@example.jp");
  assert.ok(invited);
  assert.equal(adminStatus(invited, T0), "invited");
  // 有効な管理者のものは、招待しようとしても消えない
  assert.equal(await store.invite("a1@example.jp", A1, NOW), false);
  assert.deepEqual([ids("adminSession"), ids("adminPasskey")], [["a1"], ["a1"]]);
});

test("招待の取り消し: 参加したことのない人は消し、前に管理者だった人は停止中に戻す", async () => {
  const { store } = admins();
  await store.invite("new@example.jp", A1, NOW);
  const invited = await store.findByEmail("new@example.jp");
  assert.ok(invited);
  assert.equal(await store.cancelInvite(invited.id, A1, NOW), true);
  assert.equal(await store.findByEmail("new@example.jp"), null);

  await store.disable("a2", A1, NOW);
  // 招待し直しの期限を延ばしても、前に管理者だったことは変わらない
  for (let i = 0; i < 2; i++) await store.invite("a2@example.jp", A1, NOW);
  assert.equal(await store.cancelInvite("a2", A1, NOW), true);
  assert.equal(await store.cancelInvite("a2", A1, NOW), false, "取り消し済み");
  const cancelled = await store.findByEmail("a2@example.jp");
  assert.ok(cancelled);
  assert.equal(adminStatus(cancelled, T0), "disabled");
});

test("パスキーは 1 人 1 つで、消したパスキーではログイン状態を残せず、作れない", async () => {
  const { store, db, ids } = admins();
  const passkey = db.prepare(
    'INSERT INTO "adminPasskey" ("id", "publicKey", "userId", "credentialID", "counter", "deviceType", "backedUp") VALUES (?, ?, ?, ?, 0, ?, 1)',
  );
  assert.throws(() => passkey.run("second", "k", "a2", "second", "multiDevice"), /UNIQUE/);
  assert.equal(await store.activePasskeyId("a2", "a2"), "a2");
  assert.equal(await store.activePasskeyId("a1", "a2"), null, "ほかの管理者のもの");

  db.exec(`DELETE FROM "adminPasskey" WHERE "userId" = 'a2'`);
  assert.deepEqual(ids("adminSession"), ["a1"]);
  // 確認の途中でパスキーが消されたとき
  assert.throws(
    () =>
      db.exec(`INSERT INTO "adminSession" ("id", "expiresAt", "token", "createdAt", "updatedAt", "userId", "passkeyId")
        VALUES ('late', '', 'late', '', '', 'a2', 'a2')`),
    /FOREIGN KEY/,
  );

  // 停止した管理者のものは使えない
  passkey.run("a2", "k", "a2", "a2", "multiDevice");
  db.exec(`UPDATE "adminUser" SET "disabledAt" = '${NOW.toISOString()}' WHERE "id" = 'a2'`);
  assert.equal(await store.activePasskeyId("a2", "a2"), null);
});

test("同じ人の招待が同時に 2 回届いても、どちらも受け付け、同じ 1 人の招待として記録する", async () => {
  const { store, hook, logs } = admins();
  let other: boolean | undefined;
  // 1 回目が書き込む直前に、2 回目の招待を終わらせる
  hook.before = async (sql) => {
    if (sql !== "BEGIN") return;
    hook.before = () => {};
    other = await store.invite("new@example.jp", A2, NOW);
  };
  assert.deepEqual([await store.invite("new@example.jp", A1, NOW), other], [true, true]);
  const id = (await store.findByEmail("new@example.jp"))?.id;
  assert.deepEqual(logs(), [`a2 admin.invite ${id}`, `a1 admin.invite ${id}`]);
});

test("記録: 操作した人の種類・対象の種類・端末名を残す。IP・メールアドレス・User-Agent は残さない", async () => {
  const { db, store } = admins();
  await store.invite("new@example.jp", A1, NOW);
  await store.disable("a2", { ...A1, device: "iPhone・Safari" }, NOW);
  const rows = db
    .prepare('SELECT * FROM "auditLog" ORDER BY rowid')
    .all()
    .map((r) => ({ ...r }));
  assert.deepEqual(
    rows.map((r) => [r["actorType"], r["action"], r["targetType"], r["device"]]),
    [
      ["admin", "admin.invite", "admin", "Mac・Chrome"],
      ["admin", "admin.disable", "admin", "iPhone・Safari"],
    ],
  );
  for (const row of rows) assert.doesNotMatch(Object.values(row).join(" "), /@|Mozilla|\d+\.\d+\.\d+\.\d+/);
});

test("一覧: 操作した人の種類と、人（操作した人か対象の ID）で絞り込める", async () => {
  const { binding, db } = admins();
  const add = db.prepare(
    'INSERT INTO "auditLog" ("id", "actorId", "actorType", "action", "targetType", "targetId", "device", "createdAt") VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
  );
  const at = (i: number) => new Date(T0 - i * MINUTE).toISOString();
  add.run("l1", "a1", "admin", "member.suspend", "member", "u1", "Mac・Chrome", at(1));
  add.run("l2", "s1", "staff", "staff.remove", "staff", "s2", "iPhone・Safari", at(2));
  add.run("l3", "u1", "member", "member.change_email", "member", "u1", null, at(3));
  // 会員の ID が管理者の ID と同じでも、管理者のメールアドレスを出さない
  add.run("l4", "a2", "member", "member.change_email", "member", "a2", null, at(4));
  const log = auditLogStore(binding);
  const ids = async (filter: Parameters<typeof log.list>[1]) =>
    (await log.list(1, filter)).entries.map((e) => [e.actorType, e.actor, e.targetId, e.device]);
  assert.deepEqual(await ids({}), [
    ["admin", "a1@example.jp", "u1", "Mac・Chrome"],
    ["staff", "s1", "s2", "iPhone・Safari"],
    ["member", "u1", "u1", null],
    ["member", "a2", "a2", null],
  ]);
  assert.deepEqual(await ids({ role: "staff" }), [["staff", "s1", "s2", "iPhone・Safari"]]);
  assert.deepEqual(
    (await ids({ user: "u1" })).map((e) => e[0]),
    ["admin", "member"],
    "操作した人か対象のどちらかが一致",
  );
  assert.deepEqual(
    (await ids({ role: "member", user: "u1" })).map((e) => e[0]),
    ["member"],
  );
  assert.deepEqual(await ids({ user: "u" }), [], "一部だけでは一致しない");
});

test("マイグレーション: 今ある記録の、操作した人の種類と対象の種類を埋める", () => {
  const dir = new URL("../migrations/", import.meta.url);
  const files = readdirSync(dir)
    .filter((f) => /^\d{4}_.*\.sql$/.test(f))
    .sort();
  const added = files.findIndex((f) => f.startsWith("0015_"));
  assert.ok(added > 0, "0015 のマイグレーションがある");
  const db = new DatabaseSync(":memory:");
  for (const f of files.slice(0, added)) db.exec(readFileSync(new URL(f, dir), "utf8"));
  const iso = NOW.toISOString();
  db.prepare(
    'INSERT INTO "staffUser" ("id", "name", "email", "emailVerified", "createdAt", "updatedAt") VALUES (?, ?, ?, 1, ?, ?)',
  ).run("s1", "", "s1@example.jp", iso, iso);
  const add = db.prepare(
    'INSERT INTO "auditLog" ("id", "actorId", "action", "targetId", "createdAt") VALUES (?, ?, ?, ?, ?)',
  );
  // 操作した人は、スタッフの操作ならスタッフの ID、それ以外は管理者の ID
  const before = ADMIN_ACTIONS.map((action) => [action.startsWith("staff.") ? "s1" : "a1", action] as const);
  before.forEach(([actor, action], i) => add.run(`l${i}`, actor, action, "t", iso));
  // もういないスタッフ（staffUser に行が無い）の操作も、スタッフの操作として埋める
  add.run("gone", "s-gone", "staff.remove", "t", iso);
  for (const f of files.slice(added)) db.exec(readFileSync(new URL(f, dir), "utf8"));
  assert.deepEqual(
    db
      .prepare('SELECT "actorType", "action", "targetType", "device" FROM "auditLog" ORDER BY rowid')
      .all()
      .map((r) => Object.values(r)),
    [
      ...before.map(([actor, action]) => [actor === "s1" ? "staff" : "admin", action, TARGETS[action], null]),
      ["staff", "staff.remove", "staff", null],
    ],
  );
});

test("マイグレーション: 0015 のあとに古い Worker が書いた行（対象の種類が空）を同じ規則で埋め直し、ほかの行は変えない", () => {
  const dir = new URL("../migrations/", import.meta.url);
  const files = readdirSync(dir)
    .filter((f) => /^\d{4}_.*\.sql$/.test(f))
    .sort();
  const added = files.findIndex((f) => f.startsWith("0016_"));
  assert.ok(added > 0, "0016 のマイグレーションがある");
  const db = new DatabaseSync(":memory:");
  for (const f of files.slice(0, added)) db.exec(readFileSync(new URL(f, dir), "utf8"));
  const iso = NOW.toISOString();
  // 古い Worker は操作した人の種類・対象の種類・端末を書かない（既定の admin と空になる）
  const old = db.prepare(
    'INSERT INTO "auditLog" ("id", "actorId", "action", "targetId", "createdAt") VALUES (?, ?, ?, ?, ?)',
  );
  ADMIN_ACTIONS.forEach((action, i) => old.run(`l${i}`, action.startsWith("staff.") ? "s1" : "a1", action, "t", iso));
  // 新しい Worker が書いた行（会員本人の操作と、管理者の操作）
  const current = db.prepare(
    'INSERT INTO "auditLog" ("id", "actorId", "actorType", "action", "targetType", "targetId", "device", "createdAt") VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
  );
  current.run("m", "u1", "member", "account.sign_in", "member", "u1", "iPhone・Safari", iso);
  current.run("a", "a1", "admin", "member.suspend", "member", "u1", "Mac・Safari", iso);
  for (const f of files.slice(added)) db.exec(readFileSync(new URL(f, dir), "utf8"));
  assert.deepEqual(
    db
      .prepare('SELECT "actorType", "action", "targetType", "device" FROM "auditLog" ORDER BY rowid')
      .all()
      .map((r) => Object.values(r)),
    [
      ...ADMIN_ACTIONS.map((action) => [
        action.startsWith("staff.") ? "staff" : "admin",
        action,
        TARGETS[action],
        null,
      ]),
      ["member", "account.sign_in", "member", "iPhone・Safari"],
      ["admin", "member.suspend", "member", "Mac・Safari"],
    ],
  );
});

test("記録: どの操作も、決まった対象の種類と、渡した操作した人の種類で残す", async () => {
  const { db, binding } = admins();
  const log = auditLogStore(binding);
  assert.deepEqual(Object.keys(AUDIT_ACTIONS).sort(), Object.keys(TARGETS).sort(), "記録する操作が仕様の表と同じ");
  const actions = Object.keys(TARGETS).filter((a): a is keyof typeof AUDIT_ACTIONS => Object.hasOwn(AUDIT_ACTIONS, a));
  for (const [i, action] of actions.entries())
    await log.record(action, { ...A1, type: i % 2 ? "staff" : "admin" }, `t${i}`, NOW);
  assert.deepEqual(
    db
      .prepare('SELECT "action", "actorType", "targetType" FROM "auditLog" ORDER BY rowid')
      .all()
      .map((r) => [r["action"], r["actorType"], r["targetType"]]),
    actions.map((action, i) => [action, i % 2 ? "staff" : "admin", TARGETS[action]]),
  );
});

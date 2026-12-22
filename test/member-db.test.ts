// サービス管理者が扱う会員の D1 の読み書き（src/infra/db/members.ts）。画面からの流れは e2e/15-admin-members.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Actor } from "../src/domain/audit.ts";
import { memberStore } from "../src/infra/db/members.ts";
import { memoryD1 } from "./d1.ts";

const NOW = new Date("2026-12-20T00:00:00Z");
const MAIL = { to: "taro@example.jp", subject: "通知", text: "本文" };
const MAILS = [MAIL, { ...MAIL, to: "taro.new@example.jp" }];
const A1: Actor = { type: "admin", id: "a1", device: "Mac・Chrome" };

function members() {
  const { db, binding } = memoryD1();
  const iso = NOW.toISOString();
  const addUser = db.prepare(
    'INSERT INTO "user" ("id", "name", "email", "emailVerified", "createdAt", "updatedAt", "phoneNumber") VALUES (?, ?, ?, 1, ?, ?, ?)',
  );
  addUser.run("u1", "", "taro@example.jp", iso, iso, "09011112222");
  addUser.run("u2", "", "jiro@example.jp", iso, iso, null);
  const addSession = db.prepare(
    'INSERT INTO "session" ("id", "expiresAt", "token", "createdAt", "updatedAt", "userId") VALUES (?, ?, ?, ?, ?, ?)',
  );
  addSession.run("s1", iso, "t1", iso, iso, "u1");
  addSession.run("s2", iso, "t2", iso, iso, "u1");
  addSession.run("s3", iso, "t3", iso, iso, "u2");
  const count = (sql: string, ...args: string[]) => db.prepare(sql).all(...args).length;
  return { db, store: memberStore(binding), count };
}

test("検索は、メールアドレス（大文字・小文字を区別しない）・電話番号・ID の完全一致だけ", async () => {
  const { store } = members();
  const ids = async (q: string, phone: string | null = null) => (await store.search(q, phone)).map((m) => m.id);
  assert.deepEqual(await ids("TARO@example.jp"), ["u1"]);
  assert.deepEqual(await ids("090-1111-2222", "09011112222"), ["u1"]);
  assert.deepEqual(await ids("u2"), ["u2"]);
  for (const partial of ["taro", "example.jp", "u", "0901111"]) assert.deepEqual(await ids(partial), [], partial);
  // 電話番号の形でない入力では、電話番号の無い会員を拾わない
  assert.deepEqual(await ids("nobody"), []);
});

test("メールアドレスの書き換えは、記録とログアウトを同じトランザクションで行い、ほかの会員のアドレスや同じアドレスでは何もしない", async () => {
  const { db, store, count } = members();
  assert.equal(await store.changeEmail("u1", "jiro@example.jp", A1, "理由", MAILS, NOW), false, "ほかの会員のアドレス");
  assert.equal(await store.changeEmail("u1", "taro@example.jp", A1, "理由", MAILS, NOW), false, "今と同じアドレス");
  assert.equal(await store.changeEmail("nobody", "new@example.jp", A1, "理由", MAILS, NOW), false, "いない会員");
  assert.equal(count('SELECT 1 FROM "auditLog"'), 0, "変えなかったときは記録しない");
  assert.equal(count('SELECT 1 FROM "session" WHERE "userId" = ?', "u1"), 2, "変えなかったときはログアウトしない");
  assert.equal(count('SELECT 1 FROM "mailOutbox"'), 0, "変えなかったときは知らせない");

  db.prepare('UPDATE "user" SET "emailVerified" = 0 WHERE "id" = ?').run("u1");
  assert.equal(await store.changeEmail("u1", "taro.new@example.jp", A1, "問い合わせ 1", MAILS, NOW), true);
  const user = await store.find("u1");
  assert.deepEqual([user?.email, user?.emailVerified], ["taro.new@example.jp", true]);
  assert.equal(count('SELECT 1 FROM "session" WHERE "userId" = ?', "u1"), 0, "その会員の端末はすべてログアウト");
  assert.equal(count('SELECT 1 FROM "session" WHERE "userId" = ?', "u2"), 1, "ほかの会員はそのまま");
  assert.deepEqual(
    db
      .prepare('SELECT "to", "state" FROM "mailOutbox" ORDER BY "to"')
      .all()
      .map((r) => ({ ...r })),
    [
      { to: "taro.new@example.jp", state: "ready" },
      { to: "taro@example.jp", state: "ready" },
    ],
    "前と新しいアドレスへの通知を、同じトランザクションで送信待ちに入れる",
  );
  assert.deepEqual(
    db
      .prepare('SELECT "actorId", "actorType", "action", "targetType", "targetId", "reason", "device" FROM "auditLog"')
      .all()
      .map((r) => ({ ...r })),
    [
      {
        actorId: "a1",
        actorType: "admin",
        action: "member.change_email",
        targetType: "member",
        targetId: "u1",
        reason: "問い合わせ 1",
        device: "Mac・Chrome",
      },
    ],
  );
});

test("電話番号の解除は、番号があるときだけ行い、理由と一緒に記録する。ログイン中の端末はそのまま", async () => {
  const { db, store, count } = members();
  assert.equal(await store.removePhone("u2", A1, "理由", MAIL, NOW), false, "番号の無い会員");
  assert.equal(count('SELECT 1 FROM "auditLog"'), 0);
  assert.equal(count('SELECT 1 FROM "mailOutbox"'), 0);
  assert.equal(await store.removePhone("u1", A1, "番号の持ち主から連絡", MAIL, NOW), true);
  assert.equal((await store.find("u1"))?.phoneNumber, null);
  assert.equal(count('SELECT 1 FROM "session" WHERE "userId" = ?', "u1"), 2);
  assert.equal(count('SELECT 1 FROM "mailOutbox"'), 1);
  assert.deepEqual(
    db
      .prepare('SELECT "action", "targetId", "reason" FROM "auditLog"')
      .all()
      .map((r) => ({ ...r })),
    [{ action: "member.remove_phone", targetId: "u1", reason: "番号の持ち主から連絡" }],
  );
  assert.equal(await store.removePhone("u1", A1, "理由", MAIL, NOW), false, "2 回目は何もしない");
});

test("利用の停止は、通知・記録・ログアウトを同じトランザクションで行い、再開はログイン状態に触れない。同じ状態へは何もしない", async () => {
  const { db, store, count } = members();
  const banned = () =>
    db
      .prepare('SELECT "banned" FROM "user" ORDER BY "id"')
      .all()
      .map((r) => r["banned"]);
  assert.equal(await store.setSuspended("u1", true, A1, "理由", MAIL, NOW), true);
  assert.deepEqual(banned(), [1, 0]);
  assert.equal(count('SELECT 1 FROM "session" WHERE "userId" = ?', "u1"), 0);
  assert.equal(count('SELECT 1 FROM "session" WHERE "userId" = ?', "u2"), 1, "ほかの会員はそのまま");
  assert.equal(count('SELECT 1 FROM "mailOutbox"'), 1);
  assert.equal(
    count(
      'SELECT 1 FROM "auditLog" WHERE "action" = ? AND "targetId" = ? AND "reason" = ?',
      "member.suspend",
      "u1",
      "理由",
    ),
    1,
  );
  assert.equal((await store.find("u1"))?.suspended, true);

  assert.equal(await store.setSuspended("u1", true, A1, "理由", MAIL, NOW), false, "停止中をもう一度停止しない");
  assert.equal(await store.setSuspended("u2", false, A1, "理由", MAIL, NOW), false, "利用中を再開しない");
  assert.equal(count('SELECT 1 FROM "mailOutbox"'), 1);
  assert.equal(count('SELECT 1 FROM "auditLog"'), 1);
  assert.equal(count('SELECT 1 FROM "session" WHERE "userId" = ?', "u2"), 1);

  assert.equal(await store.setSuspended("u1", false, A1, "確認済み", null, NOW), true);
  assert.deepEqual(banned(), [0, 0]);
  assert.equal(count('SELECT 1 FROM "auditLog" WHERE "action" = ?', "member.resume"), 1);
  assert.equal(count('SELECT 1 FROM "mailOutbox"'), 1, "通知の無いときは送信待ちに入れない");
  assert.equal((await store.find("u1"))?.suspended, false);
});

test("利用を停止した会員には、DB でもログインの状態とログイン方法を足さない（判定の後に停止されたとき）。再開すれば足せる", async () => {
  const { db, store } = members();
  const iso = NOW.toISOString();
  const add = {
    session: () =>
      db
        .prepare(
          'INSERT INTO "session" ("id", "expiresAt", "token", "createdAt", "updatedAt", "userId") VALUES (?, ?, ?, ?, ?, ?)',
        )
        .run("s9", iso, "t9", iso, iso, "u1"),
    account: () =>
      db
        .prepare(
          'INSERT INTO "account" ("id", "accountId", "providerId", "userId", "createdAt", "updatedAt") VALUES (?, ?, ?, ?, ?, ?)',
        )
        .run("c9", "U-9", "line", "u1", iso, iso),
  };
  await store.setSuspended("u1", true, A1, "理由", MAIL, NOW);
  assert.throws(add.session, /suspended/);
  assert.throws(add.account, /suspended/);
  await store.setSuspended("u1", false, A1, "確認済み", null, NOW);
  assert.equal(add.session().changes, 1);
  assert.equal(add.account().changes, 1);
});

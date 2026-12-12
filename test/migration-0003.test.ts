// 電話番号を SMS で確かめなくなったときのマイグレーション（migrations/0003_phone_without_sms.sql）。
// 0001・0002 を当てたメモリ上の SQLite に会員を入れてから 0003 を当て、本番の D1 に当てたときと同じ結果になるかを見る
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { z } from "zod";

const sql = (name: string) => readFileSync(new URL(`../migrations/${name}`, import.meta.url), "utf8");

function migrate(rows: [id: string, phone: string | null, verified: number | null][]) {
  const db = new DatabaseSync(":memory:");
  db.exec(sql("0001_init.sql"));
  db.exec(sql("0002_phone_and_name.sql"));
  const insert = db.prepare(
    'INSERT INTO "user" ("id", "name", "email", "emailVerified", "createdAt", "updatedAt", "phoneNumber", "phoneNumberVerified") VALUES (?, ?, ?, 1, ?, ?, ?, ?)',
  );
  for (const [id, phone, verified] of rows) insert.run(id, "", `${id}@example.jp`, "d", "d", phone, verified);
  db.exec(sql("0003_phone_without_sms.sql"));
  return db;
}

const phones = (db: DatabaseSync) =>
  z
    .array(z.object({ id: z.string(), phoneNumber: z.string().nullable() }))
    .parse(db.prepare('SELECT "id", "phoneNumber" FROM "user" ORDER BY "id"').all());

test("SMS で確かめた +81 の番号は、ハイフンなしの 11 桁になる", () => {
  const db = migrate([
    ["u1", "+819012345678", 1],
    ["u2", "+817011112222", 1],
  ]);
  assert.deepEqual(phones(db), [
    { id: "u1", phoneNumber: "09012345678" },
    { id: "u2", phoneNumber: "07011112222" },
  ]);
});

test("SMS で確かめる前の番号は、登録していなかったものとして消し、番号の無い会員はそのまま", () => {
  const db = migrate([
    ["u1", "+819012345678", 0],
    ["u2", "+818012345678", null],
    ["u3", null, null],
  ]);
  assert.deepEqual(
    phones(db).map((r) => r.phoneNumber),
    [null, null, null],
  );
});

test("確認済みかどうかの列は無くなり、電話番号の一意の索引は残る", () => {
  const db = migrate([]);
  const columns = z
    .array(z.object({ name: z.string() }))
    .parse(db.prepare('PRAGMA table_info("user")').all())
    .map((c) => c.name);
  assert.ok(columns.includes("phoneNumber"));
  assert.ok(!columns.includes("phoneNumberVerified"));
  const indexes = z
    .array(z.object({ name: z.string(), unique: z.number() }))
    .parse(db.prepare('PRAGMA index_list("user")').all());
  assert.equal(indexes.find((i) => i.name === "user_phoneNumber_uidx")?.unique, 1);
});

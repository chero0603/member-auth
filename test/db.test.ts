// D1 の読み書き（src/infra/db/）。本番と同じ表を持つメモリ上の SQLite（test/d1.ts）に対して、SQL をそのまま動かす
import assert from "node:assert/strict";
import { test } from "node:test";
import { z } from "zod";
import { cleanup } from "../src/infra/db/cleanup.ts";
import { passkeyStore, sessionStore } from "../src/infra/db/credentials.ts";
import { deviceStore } from "../src/infra/db/devices.ts";
import { all, flag, one } from "../src/infra/db/rows.ts";
import { signUpStore } from "../src/infra/db/signups.ts";
import { throttleStore } from "../src/infra/db/throttle.ts";
import { userStore } from "../src/infra/db/users.ts";
import { memoryD1 } from "./d1.ts";
import { T0 } from "./helpers.ts";

const NOW = new Date(T0);
const at = (ms: number) => new Date(T0 + ms).toISOString();
const DAY = 24 * 60 * 60 * 1000;
const ONE = "09011112222";
const TWO = "09033334444";

/** 会員 u1（taro@example.jp）と u2（Hanako@Example.jp）がいる DB */
function members() {
  const d1 = memoryD1();
  const add = d1.db.prepare(
    'INSERT INTO "user" ("id", "name", "email", "emailVerified", "createdAt", "updatedAt") VALUES (?, ?, ?, 1, ?, ?)',
  );
  add.run("u1", "", "taro@example.jp", at(0), at(0));
  add.run("u2", "", "Hanako@Example.jp", at(0), at(0));
  /** 表の行（見たい列だけを、並べた順で） */
  const rows = (table: string, ...columns: string[]) =>
    d1.db
      .prepare(`SELECT * FROM "${table}"`)
      .all()
      .map((r) => columns.map((c) => r[c]));
  const user = (id: string) => ({ ...d1.db.prepare('SELECT * FROM "user" WHERE "id" = ?').get(id) });
  return { ...d1, rows, user };
}

/** セッションを置く（expires は NOW からのミリ秒） */
const addSession = ({ db }: ReturnType<typeof members>, id: string, userId: string, expires: number, updated = 0) =>
  db
    .prepare(
      'INSERT INTO "session" ("id", "expiresAt", "token", "createdAt", "updatedAt", "userAgent", "userId") VALUES (?, ?, ?, ?, ?, ?, ?)',
    )
    .run(id, at(expires), `token-${id}`, at(0), at(updated), `agent-${id}`, userId);

test("D1 の行は、形を確かめてから返す。1 行も無ければ null か空", async () => {
  const { binding } = members();
  const id = z.object({ id: z.string() });
  assert.equal(await one(binding.prepare(`SELECT "id" FROM "user" WHERE "id" = 'x'`), id), null);
  assert.deepEqual(await one(binding.prepare(`SELECT "id" FROM "user" WHERE "id" = 'u1'`), id), { id: "u1" });
  assert.deepEqual(await all(binding.prepare('SELECT "id" FROM "user" ORDER BY "id"'), id), [
    { id: "u1" },
    { id: "u2" },
  ]);
  assert.deepEqual(await all(binding.prepare(`SELECT "id" FROM "user" WHERE "id" = 'x'`), id), []);
  await assert.rejects(one(binding.prepare('SELECT 1 AS "id"'), id), z.ZodError);
  await assert.rejects(all(binding.prepare('SELECT 1 AS "id"'), id), z.ZodError);
  assert.deepEqual([flag.parse(0), flag.parse(1)], [false, true]);
});

test("電話番号・メールアドレスが使われているか: 自分のものは除き、省いたとき（新規登録）はすべての会員から探す", async () => {
  const { binding } = members();
  const users = userStore(binding);
  assert.equal(await users.savePhone("u1", ONE, NOW), true);
  assert.deepEqual(
    [await users.phoneTaken(ONE), await users.phoneTaken(ONE, "u1"), await users.phoneTaken(ONE, "u2")],
    [true, false, true],
  );
  assert.equal(await users.phoneTaken(TWO), false);
  const email = "taro@example.jp";
  assert.deepEqual(
    [await users.emailTaken(email), await users.emailTaken(email, "u1"), await users.emailTaken(email, "u2")],
    [true, false, true],
  );
  assert.equal(await users.emailTaken("hanako@example.jp"), true, "大文字で登録されていても見つける");
  assert.equal(await users.emailTaken("other@example.jp"), false);
});

test("電話番号の登録: その会員だけを書き換え、ほかの会員の番号なら何も変えない。自分の番号は送り直せる", async () => {
  const { binding, user } = members();
  const users = userStore(binding);
  const later = new Date(T0 + 1000);
  assert.equal(await users.savePhone("u1", ONE, later), true);
  assert.deepEqual([user("u1")["phoneNumber"], user("u1")["updatedAt"]], [ONE, at(1000)]);
  assert.equal(user("u2")["phoneNumber"], null);
  assert.equal(await users.savePhone("u2", ONE, later), false);
  assert.deepEqual([user("u2")["phoneNumber"], user("u2")["updatedAt"]], [null, at(0)]);
  assert.equal(await users.savePhone("u1", ONE, later), true);
  assert.equal(await users.savePhone("いない会員", TWO, later), false);
});

test("お名前と読みの登録: その会員だけを書き換え、name は「姓 名」にする", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: T0 + 5000 });
  const { binding, user } = members();
  const users = userStore(binding);
  const before = user("u2");
  await users.saveName("u1", "山田", "太郎");
  assert.deepEqual(
    [user("u1")["familyName"], user("u1")["givenName"], user("u1")["name"], user("u1")["updatedAt"]],
    ["山田", "太郎", "山田 太郎", at(5000)],
  );
  t.mock.timers.setTime(T0 + 6000);
  await users.saveKana("u1", "ヤマダ", "タロウ");
  assert.deepEqual(
    [user("u1")["familyNameKana"], user("u1")["givenNameKana"], user("u1")["updatedAt"]],
    ["ヤマダ", "タロウ", at(6000)],
  );
  assert.deepEqual(user("u2"), before);
});

test("Google の ID トークン: その会員の、Google のものだけを返す。無ければ null", async () => {
  const { binding, db } = members();
  const users = userStore(binding);
  const add = db.prepare(
    'INSERT INTO "account" ("id", "accountId", "providerId", "userId", "idToken", "createdAt", "updatedAt") VALUES (?, ?, ?, ?, ?, ?, ?)',
  );
  add.run("a1", "x1", "line", "u1", "line-token", at(0), at(0));
  add.run("a2", "x2", "google", "u2", null, at(0), at(0));
  assert.deepEqual([await users.googleIdToken("u1"), await users.googleIdToken("u2")], [null, null]);
  add.run("a3", "x3", "google", "u1", "google-token", at(0), at(0));
  assert.deepEqual([await users.googleIdToken("u1"), await users.googleIdToken("u2")], ["google-token", null]);
});

test("端末の記録: 会員と端末の組で見分け、使うたびに最後の日時と名前を書き換える", async () => {
  const { binding, rows } = members();
  const devices = deviceStore(binding);
  assert.deepEqual([await devices.find("u1", "h1"), await devices.count("u1")], [null, 0]);
  await devices.add("u1", "h1", "Windows の Chrome", NOW, false);
  await devices.add("u1", "h2", "iPhone の Safari", NOW, true);
  const columns = ["userId", "deviceIdHash", "label", "firstSeenAt", "lastSeenAt", "notifiedAt"];
  assert.deepEqual(rows("knownDevice", ...columns), [
    ["u1", "h1", "Windows の Chrome", at(0), at(0), null],
    ["u1", "h2", "iPhone の Safari", at(0), at(0), at(0)],
  ]);
  const id = (await devices.find("u1", "h1")) ?? assert.fail("記録した端末が見つからない");
  assert.deepEqual(
    [await devices.find("u2", "h1"), await devices.count("u1"), await devices.count("u2")],
    [null, 2, 0],
  );
  await devices.touch(id, "Windows の Edge", new Date(T0 + DAY));
  assert.deepEqual(rows("knownDevice", ...columns), [
    ["u1", "h1", "Windows の Edge", at(0), at(DAY), null],
    ["u1", "h2", "iPhone の Safari", at(0), at(0), at(0)],
  ]);
});

test("最近の新しい端末: その会員の、since より後に知らせたものを、新しい順に 5 件。今の端末は除く", async () => {
  const { binding } = members();
  const devices = deviceStore(binding);
  for (const n of [0, 3, 1, 2, 6, 5, 4, 7]) await devices.add("u1", `h${n}`, `端末${n}`, new Date(T0 + n * DAY), true);
  await devices.add("u1", "first", "最初の端末", new Date(T0 + 8 * DAY), false);
  await devices.add("u2", "other", "ほかの会員の端末", new Date(T0 + 8 * DAY), true);
  const labels = async (since: number, current: string) =>
    (await devices.recentNew("u1", new Date(T0 + since * DAY), current)).map((d) => d.label);
  assert.deepEqual(await labels(0, "h6"), ["端末7", "端末5", "端末4", "端末3", "端末2"]);
  assert.deepEqual(await devices.recentNew("u1", new Date(T0 + 6 * DAY), "x"), [
    { label: "端末7", notifiedAt: at(7 * DAY) },
  ]);
});

test("パスキー: その会員のものだけを、作った順に返す", async () => {
  const { binding, db } = members();
  const passkeys = passkeyStore(binding);
  assert.deepEqual([await passkeys.list("u1"), await passkeys.count("u1")], [[], 0]);
  const add = db.prepare(
    'INSERT INTO "passkey" ("id", "name", "publicKey", "userId", "credentialID", "counter", "deviceType", "backedUp", "createdAt") VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?)',
  );
  add.run("p2", null, "k", "u1", "c2", "singleDevice", 0, at(2));
  add.run("p1", "会社の PC", "k", "u1", "c1", "multiDevice", 1, at(1));
  add.run("p3", "ほかの会員", "k", "u2", "c3", "multiDevice", 1, at(0));
  assert.deepEqual(await passkeys.list("u1"), [
    { id: "p1", name: "会社の PC", createdAt: at(1), backedUp: true },
    { id: "p2", name: null, createdAt: at(2), backedUp: false },
  ]);
  assert.deepEqual([await passkeys.count("u1"), await passkeys.count("u2")], [2, 1]);
  assert.deepEqual(
    [await passkeys.find("p1", "u1"), await passkeys.find("p2", "u1"), await passkeys.find("p3", "u1")],
    [{ name: "会社の PC" }, { name: null }, null],
  );
});

test("ログイン中のセッション: その会員の期限内のものを、最後に使った順に返す。消すのは指した 1 つだけで、ほかの会員のものは消さない", async () => {
  const d1 = members();
  const sessions = sessionStore(d1.binding);
  addSession(d1, "s1", "u1", DAY, 1);
  addSession(d1, "s2", "u1", DAY, 2);
  addSession(d1, "expired", "u1", 0);
  addSession(d1, "other", "u2", DAY);
  assert.deepEqual(await sessions.listActive("u1", NOW), [
    { id: "s2", userAgent: "agent-s2", updatedAt: at(2) },
    { id: "s1", userAgent: "agent-s1", updatedAt: at(1) },
  ]);
  const ids = () => d1.rows("session", "id").flat();
  await sessions.remove("other", "u1");
  assert.deepEqual(ids(), ["s1", "s2", "expired", "other"]);
  await sessions.remove("s1", "u1");
  await sessions.removeByToken("token-other");
  assert.deepEqual(ids(), ["s2", "expired"]);
});

test("毎日の掃除: 期限が切れた記録だけを消す", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: T0 });
  const log = t.mock.method(console, "log", () => {});
  const d1 = members();
  const { db, binding, rows } = d1;
  addSession(d1, "old", "u1", -1);
  addSession(d1, "now", "u1", 0);
  const verification = db.prepare(
    'INSERT INTO "verification" ("id", "identifier", "value", "expiresAt", "createdAt", "updatedAt") VALUES (?, ?, ?, ?, ?, ?)',
  );
  verification.run("old", "a", "", at(-1), at(0), at(0));
  verification.run("now", "b", "", at(0), at(0), at(0));
  const throttle = db.prepare(
    'INSERT INTO "throttle" ("id", "key", "count", "windowStart", "lastAt") VALUES (?, ?, 1, 0, ?)',
  );
  throttle.run("old", "a", T0 - 2 * DAY - 1);
  throttle.run("now", "b", T0 - 2 * DAY);
  const rate = db.prepare('INSERT INTO "rateLimit" ("id", "key", "count", "lastRequest") VALUES (?, ?, 1, ?)');
  rate.run("old", "a", T0 - DAY - 1);
  rate.run("now", "b", T0 - DAY);
  const devices = deviceStore(binding);
  await devices.add("u1", "old", "old", new Date(T0 - 400 * DAY - 1), false);
  await devices.add("u1", "now", "now", new Date(T0 - 400 * DAY), false);
  // どの表からいくつ消したかをログで見分けられるよう、期限の切れたセッションだけ 1 つ多くする
  addSession(d1, "older", "u2", -DAY);
  await cleanup(binding);
  for (const table of ["session", "verification", "throttle", "rateLimit"]) {
    assert.deepEqual(rows(table, "id"), [["now"]], table);
  }
  assert.deepEqual(rows("knownDevice", "label"), [["now"]]);
  assert.equal(rows("user", "id").length, 2);
  assert.deepEqual(log.mock.calls[0]?.arguments, ["cleanup", [2, 1, 1, 1, 1, 0]]);
});

test("回数制限: 上限と間隔の中で 1 回分ずつ数え、窓が過ぎたら数え直す", async () => {
  const { binding, rows } = members();
  const throttle = throttleStore(binding);
  const limit = { windowSec: 3600, max: 3, minGapSec: [30, 60] };
  const take = (sec: number) => throttle.take([{ key: "k", limit }], T0 + sec * 1000);
  const row = () => rows("throttle", "key", "count", "windowStart", "lastAt")[0];
  assert.equal(await throttle.waitSec("k", limit, T0), 0);
  assert.deepEqual(await take(0), { ok: true });
  assert.deepEqual(row(), ["k", 1, T0, T0]);
  assert.equal(await throttle.waitSec("k", limit, T0 + 10_000), 20);
  assert.deepEqual(await take(29), { ok: false, reason: "gap", retryAfterSec: 1 });
  assert.deepEqual(row(), ["k", 1, T0, T0], "制限にかかったら足さない");
  assert.deepEqual(await take(30), { ok: true });
  assert.deepEqual(row(), ["k", 2, T0, T0 + 30_000]);
  assert.deepEqual(await take(89), { ok: false, reason: "gap", retryAfterSec: 1 });
  assert.deepEqual(await take(90), { ok: true });
  assert.deepEqual(await take(3599), { ok: false, reason: "max", retryAfterSec: 1 });
  assert.deepEqual(await take(3600), { ok: true });
  assert.deepEqual(row(), ["k", 1, T0 + 3_600_000, T0 + 3_600_000]);
});

test("回数制限: 間隔の決め方（無し・1 つ・送った回数ごと。最後より後は最後の値）ごとに、SQL が判定と食い違わない", async () => {
  for (const [minGapSec, gaps] of [
    [undefined, [0, 0, 0, 0]],
    [20, [20, 20, 20, 20]],
    [
      [10, 20, 30],
      [10, 20, 30, 30],
    ],
  ] as const) {
    const throttle = throttleStore(members().binding);
    const limit = { windowSec: 3600, max: 9, ...(minGapSec === undefined ? {} : { minGapSec: [minGapSec].flat() }) };
    let now = T0;
    const take = (at: number) => throttle.take([{ key: "k", limit }], at);
    assert.deepEqual(await take(now), { ok: true });
    for (const gap of gaps) {
      if (gap > 0) assert.equal((await take(now + gap * 1000 - 1)).ok, false, `${JSON.stringify(minGapSec)} ${gap}`);
      now += gap * 1000;
      assert.deepEqual(await take(now), { ok: true }, `${JSON.stringify(minGapSec)} ${gap}`);
    }
  }
  const single = throttleStore(members().binding);
  const limit = { windowSec: 3600, max: 9, minGapSec: 20 };
  assert.deepEqual(await single.take([{ key: "k", limit }], T0), { ok: true });
  assert.deepEqual(await single.take([{ key: "k", limit }], T0 + 19_999), {
    ok: false,
    reason: "gap",
    retryAfterSec: 1,
  });
});

test("回数制限をまとめて確かめる: 1 つでもかかれば、どれにも足さない。理由は並べた順で最初にかかったもの", async () => {
  const { binding, rows } = members();
  const throttle = throttleStore(binding);
  const address = { key: "address", limit: { windowSec: 3600, max: 1 } };
  const ip = { key: "ip", limit: { windowSec: 60, max: 5 } };
  const counts = () => rows("throttle", "key", "count");
  assert.deepEqual(await throttle.take([address, ip], T0), { ok: true });
  assert.deepEqual(await throttle.take([ip, address], T0 + 1000), { ok: false, reason: "max", retryAfterSec: 3599 });
  assert.deepEqual(counts(), [
    ["address", 1],
    ["ip", 1],
  ]);
  assert.deepEqual(await throttle.take([ip], T0 + 1000), { ok: true });
  assert.deepEqual(counts(), [
    ["address", 1],
    ["ip", 2],
  ]);
  // 記録は鍵ごとに見る（後ろの制限だけが上限のとき）
  const loose = { ...address, limit: { windowSec: 3600, max: 9 } };
  const full = { ...ip, limit: { windowSec: 60, max: 2 } };
  assert.deepEqual(await throttle.take([loose, full], T0 + 1000), { ok: false, reason: "max", retryAfterSec: 59 });
  // 窓の長さは制限ごとに見る（ip は 60 秒で数え直し、address はまだ数え続ける）
  assert.deepEqual(await throttle.take([loose, ip], T0 + 60_000), { ok: true });
  assert.deepEqual(counts(), [
    ["address", 2],
    ["ip", 1],
  ]);
});

test("回数制限: 時刻を省くと今の時刻で数える", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: T0 });
  const throttle = throttleStore(members().binding);
  const limit = { windowSec: 60, max: 1 };
  assert.deepEqual(await throttle.take([{ key: "k", limit }]), { ok: true });
  t.mock.timers.setTime(T0 + 1000);
  assert.equal(await throttle.waitSec("k", limit), 59);
});

test("回数制限: 加算されず、判定でも理由が分からなければ、通さずに失敗にする", async () => {
  const { binding, db } = members();
  // 加算だけを黙って捨てる（SQL と判定が食い違ったとき）
  db.exec('CREATE TRIGGER "drop" BEFORE INSERT ON "throttle" BEGIN SELECT RAISE(IGNORE); END');
  await assert.rejects(
    throttleStore(binding).take([{ key: "k", limit: { windowSec: 60, max: 1 } }], T0),
    /回数制限の SQL と判定.*が食い違っています/,
  );
});

const DATA = { email: "taro@example.jp" };

test("新規登録の途中の情報: 置いた中身を読み、書き換えても期限は変わらない。ハッシュが違えば見つからない", async () => {
  const { binding, rows } = members();
  const signUps = signUpStore(binding);
  const expiresAt = new Date(T0 + DAY);
  await signUps.start("h1", DATA, NOW, expiresAt);
  const columns = ["identifier", "expiresAt", "createdAt", "updatedAt"];
  assert.deepEqual(rows("verification", ...columns), [["signup:h1", at(DAY), at(0), at(0)]]);
  assert.deepEqual(await signUps.find("h1"), { claimed: false, done: false, data: DATA, expiresAt });
  assert.equal(await signUps.find("h2"), null);
  await signUps.start("h2", DATA, NOW, expiresAt);
  const changed = { email: "jiro@example.jp" };
  await signUps.save("h1", changed, new Date(T0 + 1000));
  assert.deepEqual((await signUps.find("h1"))?.data, changed);
  assert.deepEqual((await signUps.find("h2"))?.data, DATA);
  assert.deepEqual(rows("verification", ...columns), [
    ["signup:h1", at(DAY), at(0), at(1000)],
    ["signup:h2", at(DAY), at(0), at(0)],
  ]);
});

test("新規登録の途中の情報: 壊れた中身は null にする", async () => {
  const { binding, db } = members();
  const signUps = signUpStore(binding);
  await signUps.start("h1", DATA, NOW, new Date(T0 + DAY));
  for (const value of ["{", '{"email":1}']) {
    db.prepare('UPDATE "verification" SET "value" = ?').run(value);
    assert.equal((await signUps.find("h1"))?.data, null, value);
  }
});

test("新規登録を受け取る: 期限内の 1 回だけ。受け取ると中身は消え、やめる操作は busy になる。戻せばやり直せる", async () => {
  const { binding, rows } = members();
  const signUps = signUpStore(binding);
  // 期限は D1 の時計で比べるので、今を基準にする
  const start = new Date();
  const expiresAt = new Date(start.getTime() + DAY);
  const mark = new Date(start.getTime() + 2 * DAY);
  await signUps.start("h1", DATA, start, expiresAt);
  await signUps.start("h2", DATA, start, expiresAt);
  await signUps.start("old", DATA, start, new Date(start.getTime() - 1000));
  assert.equal(await signUps.claim("old", mark), "gone");
  assert.equal(await signUps.claim("無い", mark), "gone");
  assert.equal(await signUps.claim("h1", mark), "done");
  assert.deepEqual(await signUps.find("h1"), { claimed: true, done: false, data: null, expiresAt: mark });
  assert.deepEqual([await signUps.claim("h1", mark), await signUps.cancel("h1")], ["busy", "busy"]);
  assert.equal((await signUps.find("h2"))?.claimed, false);

  const changed = { email: "jiro@example.jp" };
  await signUps.release("h1", changed, new Date(T0), expiresAt);
  assert.deepEqual(await signUps.find("h1"), { claimed: false, done: false, data: changed, expiresAt });
  assert.equal(rows("verification", "identifier", "updatedAt").find(([i]) => i === "signup:h1")?.[1], at(0));
  assert.deepEqual([await signUps.cancel("h1"), await signUps.cancel("h1")], ["done", "gone"]);
  assert.equal(await signUps.find("h1"), null);
  assert.notEqual(await signUps.find("h2"), null);
});

test("新規登録を受け取った印: 済んだら done にし、続けられなければ印だけを消す", async () => {
  const { binding, rows } = members();
  const signUps = signUpStore(binding);
  const later = new Date(Date.now() + DAY);
  for (const hash of ["h1", "h2"]) {
    await signUps.start(hash, DATA, NOW, later);
    assert.equal(await signUps.claim(hash, later), "done");
  }
  await signUps.finish("h1");
  assert.deepEqual(await signUps.find("h1"), { claimed: true, done: true, data: null, expiresAt: later });
  assert.equal((await signUps.find("h2"))?.done, false);
  assert.equal(await signUps.cancel("h1"), "busy");
  await signUps.discard("h2");
  assert.deepEqual(rows("verification", "identifier"), [["signup-claimed:h1"]]);
});

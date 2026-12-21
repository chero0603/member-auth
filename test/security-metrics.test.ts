// 確認コードの送信と照合の匿名集計（Workers Analytics Engine。#267）。処理ごとに結果が決まったとき 1 回だけ、
// 処理名・結果・環境・ロール（会員・管理者・スタッフ。#380）・件数 1 を書く。成功も数え（率の分母）、宛先・IP・会員 ID は書かない。
// 計測の障害は業務に伝えない
import assert from "node:assert/strict";
import { test } from "node:test";
import { type App, startApp } from "./app.ts";
import {
  addMember,
  addOther,
  answerAs,
  comeBack,
  lastCode,
  MINUTE,
  signedIn,
  startAt,
  TARO,
  wrongCode,
} from "./flows.ts";
import { T0 } from "./helpers.ts";

const ENV = "localhost:8787";
/**
 * 書いた点を「処理名 結果」に並べる。形（blobs・doubles・indexes）が決めたとおりか、
 * blob4 のロールが role（会員の画面なら member）かも確かめる
 */
const counted = (app: App, role = "member") =>
  app.points.splice(0).map((p) => {
    const blobs = (p.blobs ?? []).filter((b) => typeof b === "string");
    const [operation, outcome, env, written] = blobs;
    assert.deepEqual(
      [blobs.length, p.blobs?.length, env, written, p.doubles, p.indexes],
      [4, 4, ENV, role, [1], [operation]],
    );
    return `${operation} ${outcome}`;
  });

test("送信: 送った・再送待ち・上限・送信の障害を分けて数える", async (t) => {
  const app = startAt(t);
  const tab = app.browser();
  await tab.post("/login/email", { email: TARO });
  await tab.post("/login/email/resend");
  assert.deepEqual(counted(app), ["code.send sent", "code.send recent"]);

  // 1 時間に 5 通まで（再送の間隔 30・60・120 秒をあけて）
  for (const sec of [30, 60, 120, 120]) {
    t.mock.timers.tick(sec * 1000);
    await tab.post("/login/email/resend");
  }
  t.mock.timers.tick(120_000);
  await tab.post("/login/email/resend");
  assert.deepEqual(counted(app), [...Array<string>(4).fill("code.send sent"), "code.send limited"]);

  t.mock.method(console, "error", () => {});
  t.mock.method(globalThis, "fetch", async () => new Response("", { status: 500 }));
  app.bindings.config.mail = { transport: "mailpit", url: "http://localhost:8025", from: "a@b.jp" };
  await app.browser().post("/login/email", { email: "hanako@example.jp" });
  assert.deepEqual(counted(app), ["code.send failed"]);
});

test("照合: 成功・不一致・上限・期限切れを分けて数える。会員のいないアドレスの正しいコードも成功", async (t) => {
  const app = startAt(t);
  addMember(app);
  const tab = app.browser();
  await tab.post("/login/email", { email: TARO });
  for (let i = 0; i < 4; i++) await tab.post("/login/email/verify", { otp: wrongCode(app) });
  assert.deepEqual(counted(app), [
    "code.send sent",
    ...Array<string>(3).fill("code.verify mismatch"),
    "code.verify limited",
  ]);

  t.mock.timers.tick(2 * MINUTE);
  await tab.post("/login/email/resend");
  t.mock.timers.tick(6 * MINUTE);
  await tab.post("/login/email/verify", { otp: lastCode(app) });
  assert.deepEqual(counted(app), ["code.send sent", "code.verify expired"]);

  t.mock.timers.setTime(T0 + 60 * MINUTE);
  const other = app.browser();
  await other.post("/login/email", { email: "hanako@example.jp" });
  assert.equal((await other.post("/login/email/verify", { otp: lastCode(app) })).location, "/signup");
  await tab.post("/login/email/resend");
  assert.equal((await tab.post("/login/email/verify", { otp: lastCode(app) })).location, "/mypage");
  assert.deepEqual(counted(app), ["code.send sent", "code.verify success", "code.send sent", "code.verify success"]);
});

test("照合: D1 の障害で確かめられなければ、依存先の障害として数える", async (t) => {
  t.mock.method(console, "error", () => {});
  const app = startAt(t);
  addMember(app);
  const tab = app.browser();
  await tab.post("/login/email", { email: TARO });
  app.hook.before = (sql) => {
    if (/"verification"/.test(sql)) throw new Error("D1 の障害");
  };
  await tab.post("/login/email/verify", { otp: lastCode(app) });
  assert.deepEqual(counted(app), ["code.send sent", "code.verify failed"]);
});

test("送信: D1 の障害で回数を確かめられなければ、依存先の障害として数える", async (t) => {
  t.mock.method(console, "error", () => {});
  const app = startAt(t);
  addMember(app);
  app.hook.before = (sql) => {
    if (sql === "BEGIN") throw new Error("D1 の障害"); // 回数の記録は batch で書く
  };
  await app.browser().post("/login/email", { email: TARO });
  assert.deepEqual(counted(app), ["code.send failed"]);
});

test("照合: 本人確認・メールアドレスの変更・新規登録のコードも数える", async (t) => {
  const { app, tab } = await signedIn(t);
  t.mock.timers.tick(11 * MINUTE);
  await tab.get("/email/change");
  await tab.post("/reauth/email");
  await tab.post("/reauth/email/verify", { otp: lastCode(app) });
  await tab.get("/reauth/done");
  await tab.post("/email/change", { email: "new@example.jp" });
  await tab.post("/email/change/verify", { otp: wrongCode(app) });
  await tab.post("/email/change/verify", { otp: lastCode(app) });
  assert.deepEqual(counted(app), [
    "code.send sent",
    "code.verify success",
    "code.send sent",
    "code.verify mismatch",
    "code.verify success",
  ]);

  // コードは正しいが、確かめるあいだにほかの会員がそのアドレスを使った（分類できない結果は unknown）
  await tab.post("/email/change", { email: "other@example.jp" });
  addOther(app, { email: "other@example.jp" });
  await tab.post("/email/change/verify", { otp: lastCode(app) });
  assert.deepEqual(counted(app), ["code.send sent", "code.verify unknown"]);
});

test("照合: 足りない項目の登録で、メールアドレスを確かめるコードも数える", async (t) => {
  const { app, tab } = await signedIn(t, { email: "line-x@noemail.invalid", emailVerified: 0 });
  await tab.post("/onboarding", { email: "new@example.jp" });
  await tab.post("/onboarding/verify", { emailOtp: wrongCode(app) });
  await tab.post("/onboarding/verify", { emailOtp: lastCode(app) });
  assert.deepEqual(counted(app), ["code.send sent", "code.verify mismatch", "code.verify success"]);
});

const SIGNUP = { familyName: "佐藤", givenName: "花子", familyNameKana: "サトウ", givenNameKana: "ハナコ" };

test("照合: LINE の新規登録で確かめるコードも数える。ほかの会員のアドレス（お知らせを送った）でも結果どおりに数える", async (t) => {
  const app = startApp(t);
  addMember(app);
  const tab = app.browser();
  answerAs(t, { sub: "U-1", name: "はなこ" });
  await comeBack(tab, "line", (await tab.post("/login/line")).location);
  await tab.post("/signup", { ...SIGNUP, phone: "07020000001", email: TARO });
  await tab.post("/signup/verify", { otp: "123456" });
  assert.deepEqual(counted(app), ["code.send sent", "code.verify mismatch"]);

  const next = app.browser();
  answerAs(t, { sub: "U-2", name: "じろう" });
  await comeBack(next, "line", (await next.post("/login/line")).location);
  await next.post("/signup", { ...SIGNUP, phone: "07020000002", email: "jiro@example.jp" });
  assert.equal((await next.post("/signup/verify", { otp: lastCode(app) })).location, "/mypage?done=registered");
  assert.deepEqual(counted(app), ["code.send sent", "code.verify success"]);
});

test("ロール: 管理者とスタッフのログインのコードは、会員と分けて数える。宛先と ID は書かない", async (t) => {
  const app = startAt(t);
  const now = new Date().toISOString();
  const later = new Date(Date.now() + 60 * MINUTE).toISOString();
  app.db
    .prepare(
      'INSERT INTO "adminUser" ("id", "name", "email", "emailVerified", "joinedBefore", "inviteExpiresAt", "createdAt", "updatedAt") VALUES (?, ?, ?, 1, 0, ?, ?, ?)',
    )
    .run("boss", "boss@example.jp", "boss@example.jp", later, now, now);
  app.db
    .prepare(
      'INSERT INTO "staffUser" ("id", "name", "email", "emailVerified", "createdAt", "updatedAt") VALUES (?, ?, ?, 1, ?, ?)',
    )
    .run("s1", "", "owner@example.jp", now, now);
  for (const [role, path, email, done] of [
    ["admin", "/admin/login", "boss@example.jp", "/admin/passkey"],
    ["staff", "/staff/login", "owner@example.jp", "/staff"],
  ] as const) {
    const tab = app.browser();
    await tab.post(path, { email });
    await app.settle();
    await tab.post(`${path}/verify`, { otp: wrongCode(app) });
    assert.equal((await tab.post(`${path}/verify`, { otp: lastCode(app) })).location, done);
    const written = JSON.stringify(app.points);
    assert.deepEqual(counted(app, role), ["code.send sent", "code.verify mismatch", "code.verify success"]);
    for (const secret of [email, "boss", "s1", "192.0.2"]) assert.doesNotMatch(written, new RegExp(secret));
  }
});

test("1 回の要求で、同じ処理は 1 点だけ。宛先・IP アドレス・会員 ID は書かない", async (t) => {
  const app = startAt(t);
  addMember(app);
  const tab = app.browser();
  await tab.post("/login/email", { email: TARO });
  await tab.post("/login/email/verify", { otp: lastCode(app) });
  const written = JSON.stringify(app.points);
  assert.deepEqual(counted(app), ["code.send sent", "code.verify success"]);
  for (const secret of [TARO, "taro", "192.0.2", "u1"]) assert.doesNotMatch(written, new RegExp(secret));
});

test("計測の障害: 書けなくても画面の結果は変わらず、障害をログに 1 回出す", async (t) => {
  const errors = t.mock.method(console, "error", () => {});
  const app = startAt(t);
  addMember(app);
  app.metricFaults.write = true;
  const tab = app.browser();
  const sent = await tab.post("/login/email", { email: TARO });
  assert.equal(sent.location, "/login/email/code");
  assert.equal((await tab.post("/login/email/verify", { otp: lastCode(app) })).location, "/mypage");
  const logged = errors.mock.calls.map((c) => String(c.arguments[0])).filter((l) => l.includes("metrics.write_failed"));
  assert.equal(logged.length, 2, "要求ごとに 1 回");
  assert.match(logged[0] ?? "", /"operation":"metrics.write"/);
  assert.deepEqual(app.points, []);
});

test("計測の設定が無い環境（Analytics Engine の割り当てなし）でも、送信と照合は動く", async (t) => {
  const app = startAt(t);
  addMember(app);
  app.bindings.METRICS = undefined;
  const tab = app.browser();
  await tab.post("/login/email", { email: TARO });
  assert.equal((await tab.post("/login/email/verify", { otp: lastCode(app) })).location, "/mypage");
});

test("二重記録: 同じ要求で同じ処理を 2 回数えても 1 点だけ。処理が違えば別に数える", async () => {
  const { securityMetrics } = await import("../src/infra/security-metrics.ts");
  const points: AnalyticsEngineDataPoint[] = [];
  const count = securityMetrics({ writeDataPoint: (p) => points.push(p ?? {}) }, ENV, () => {})("member");
  count({ operation: "code.verify", outcome: "mismatch" });
  count({ operation: "code.verify", outcome: "success" });
  count({ operation: "code.send", outcome: "sent" });
  assert.deepEqual(
    points.map((p) => p.blobs),
    [
      ["code.verify", "mismatch", ENV, "member"],
      ["code.send", "sent", ENV, "member"],
    ],
  );
});

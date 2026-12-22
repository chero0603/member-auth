// 会員本人の操作の記録（docs/rules.md「会員の操作を記録し、マイページで見せる」。#379）。ログインと設定の変更が
// 成功したときだけ、会員本人の操作として端末名つきで残す。記録できなくても操作は止めない。マイページの表示は test/mypage.test.ts
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { cleanup } from "../src/infra/db/cleanup.ts";
import { type App, startApp } from "./app.ts";
import {
  addAccount,
  addMember,
  answerAs,
  comeBack,
  lastCode,
  MINUTE,
  type Provider,
  rows,
  screen,
  signedIn,
  signIn,
  startAt,
  type Tab,
  TARO,
  wrongCode,
} from "./flows.ts";
import { T0 } from "./helpers.ts";
import { authenticator } from "./webauthn.ts";

const ORIGIN = "http://localhost:8787";
const IPHONE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";
const DEVICE = "iPhone・Safari";
const DAY = 24 * 60 * MINUTE;
const PROFILES = {
  line: { sub: "line-1", name: "太郎" },
  google: { sub: "google-1", email: TARO, email_verified: true },
} as const;

/** iPhone の Safari のブラウザ */
function iphone(app: App) {
  const tab = app.browser();
  tab.headers.set("user-agent", IPHONE);
  return tab;
}

/**
 * 前に読んだあとに増えた記録を「操作 操作した人 端末」で返す。どれも会員本人の操作で、対象は本人（操作した人と同じ ID）
 * であることも確かめる
 */
function recorder(app: App) {
  let seen = rows(app, "auditLog", "id").length;
  return () => {
    const added = app.db.prepare('SELECT * FROM "auditLog" ORDER BY rowid').all().slice(seen);
    seen += added.length;
    return added.map((r) => {
      assert.deepEqual(
        [r["actorType"], r["targetType"], r["targetId"], r["reason"]],
        ["member", "member", r["actorId"], null],
      );
      return `${String(r["action"])} ${String(r["actorId"])} ${String(r["device"])}`;
    });
  };
}

/** ログイン中の u1（iPhone）。セッションは直接置くので、ログインの記録は無い */
async function member(t: TestContext) {
  const { app, tab } = await signedIn(t);
  tab.headers.set("user-agent", IPHONE);
  return { app, tab };
}

async function registerPasskey(tab: Tab, key: ReturnType<typeof authenticator>) {
  const options: unknown = JSON.parse((await tab.get("/api/auth/passkey/generate-register-options")).text);
  return tab.json("/api/auth/passkey/verify-registration", { response: key.register(options) });
}

async function passkeyLogin(tab: Tab, key: ReturnType<typeof authenticator>) {
  const options: unknown = JSON.parse((await tab.get("/api/auth/passkey/generate-authenticate-options")).text);
  return tab.json("/api/auth/passkey/verify-authentication", { response: key.authenticate(options) });
}

async function providerLogin(t: TestContext, tab: Tab, provider: Provider) {
  answerAs(t, PROFILES[provider]);
  return comeBack(tab, provider, (await tab.post(`/login/${provider}`)).location);
}

const auditFailures = (calls: { arguments: unknown[] }[]) =>
  calls.map((c) => String(c.arguments[0])).filter((line) => line.includes("audit.write_failed"));

test("ログイン: メールのコード・本人確認で、本人の操作として端末名つきで 1 行ずつ残る", async (t) => {
  const app = startAt(t);
  addMember(app);
  const next = recorder(app);
  const tab = iphone(app);
  assert.equal((await signIn(app, tab)).location, "/mypage");
  assert.deepEqual(next(), [`account.sign_in u1 ${DEVICE}`]);

  t.mock.timers.tick(11 * MINUTE);
  assert.equal((await tab.get("/email/change")).location, "/reauth");
  await tab.post("/reauth/email");
  assert.equal((await tab.post("/reauth/email/verify", { otp: lastCode(app) })).location, "/reauth/done");
  assert.deepEqual(next(), [`account.sign_in u1 ${DEVICE}`], "本人確認");
});

// 新規登録の途中の情報の期限は D1 の時刻でも確かめるので、時計は止めない（test/login.test.ts と同じ）
test("ログイン: 新規登録の完了でも、作った会員の操作として残る", async (t) => {
  const app = startApp(t);
  const next = recorder(app);
  const fresh = iphone(app);
  assert.equal((await signIn(app, fresh, "hanako@example.jp")).location, "/signup");
  const form = { familyName: "佐藤", givenName: "花子", familyNameKana: "サトウ", givenNameKana: "ハナコ" };
  const done = await fresh.post("/signup", { ...form, phone: "07020000001" });
  assert.equal(done.location, "/mypage?done=registered");
  const [id] =
    rows(app, "user", "id", "email").find((r) => r[1] === "hanako@example.jp") ?? assert.fail("会員ができた");
  assert.deepEqual(next(), [`account.sign_in ${String(id)} ${DEVICE}`], "新規登録の完了");
});

test("ログイン: LINE・Google・パスキーでも残る", async (t) => {
  const { app, tab } = await member(t);
  addAccount(app, "line");
  addAccount(app, "google");
  const key = authenticator(ORIGIN);
  assert.equal((await registerPasskey(tab, key)).status, 200);
  const next = recorder(app);
  for (const provider of ["line", "google"] as const)
    assert.equal((await providerLogin(t, iphone(app), provider)).location, "/mypage", provider);
  assert.equal((await passkeyLogin(iphone(app), key)).status, 200);
  assert.deepEqual(next(), Array<string>(3).fill(`account.sign_in u1 ${DEVICE}`));
});

test("設定の変更: メールアドレス・電話番号・パスキー・LINE と Google・ほかの端末のログアウト・ログアウトが 1 行ずつ残る", async (t) => {
  const { app, tab } = await member(t);
  const next = recorder(app);
  await tab.post("/email/change", { email: "new@example.jp" });
  assert.equal((await tab.post("/email/change/verify", { otp: lastCode(app) })).location, "/mypage?done=email");
  assert.deepEqual(next(), [`account.change_email u1 ${DEVICE}`]);

  // 電話番号は、変更の画面と、お客様情報の保存のどちらで変えても残る。お名前だけの変更は残さない（範囲外）
  assert.equal((await tab.post("/phone/change", { phone: "09055556666" })).location, "/mypage?done=phone");
  const customer = async (values: Record<string, string>) => {
    const revision = screen(await tab.get("/mypage?edit=customer")).values["revision"] ?? "";
    const names = { familyName: "山田", givenName: "太郎", familyNameKana: "ヤマダ", givenNameKana: "タロウ" };
    return (await tab.post("/mypage/customer", { revision, ...names, ...values })).location;
  };
  assert.equal(await customer({ phone: "09077778888" }), "/mypage?done=customer#customer");
  assert.equal(await customer({ phone: "09077778888", givenName: "次郎" }), "/mypage?done=customer#customer");
  assert.deepEqual(next(), [`account.change_phone u1 ${DEVICE}`, `account.change_phone u1 ${DEVICE}`]);

  assert.equal((await registerPasskey(tab, authenticator(ORIGIN))).status, 200);
  const [passkey] = rows(app, "passkey", "id")[0] ?? assert.fail("パスキーを登録した");
  assert.equal((await tab.post(`/passkeys/${String(passkey)}/delete`)).location, "/mypage?done=passkey-deleted");
  assert.deepEqual(next(), [`account.add_passkey u1 ${DEVICE}`, `account.remove_passkey u1 ${DEVICE}`]);

  for (const provider of ["line", "google"] as const) {
    answerAs(t, PROFILES[provider]);
    assert.doesNotMatch(
      (await comeBack(tab, provider, (await tab.post(`/link/${provider}`)).location)).location ?? "",
      /error/,
    );
  }
  for (const provider of ["line", "google"]) await tab.post(`/unlink/${provider}`);
  assert.deepEqual(rows(app, "account", "id"), []);
  assert.deepEqual(next(), [
    `account.link_line u1 ${DEVICE}`,
    `account.link_google u1 ${DEVICE}`,
    `account.unlink_line u1 ${DEVICE}`,
    `account.unlink_google u1 ${DEVICE}`,
  ]);

  // 追加・解除の通知のメールを送り終えてから、確認コードのメールを読む。同じ宛先に送った変更のコードから 1 分あける
  await app.settle();
  t.mock.timers.tick(MINUTE);
  const other = iphone(app);
  assert.equal((await signIn(app, other, "new@example.jp")).location, "/mypage");
  next();
  assert.equal((await tab.post("/sessions/revoke-others")).location, "/mypage?done=revoked");
  assert.equal((await tab.post("/logout")).location, "/");
  assert.deepEqual(next(), [`account.sign_out_others u1 ${DEVICE}`, `account.sign_out u1 ${DEVICE}`]);
});

test("失敗した操作・取り消した操作と、セッションの延長は記録しない", async (t) => {
  const { app, tab } = await member(t);
  addAccount(app, "line");
  const next = recorder(app);
  const anon = iphone(app);
  await anon.post("/login/email", { email: TARO });
  await anon.post("/login/email/verify", { otp: wrongCode(app) });
  t.mock.timers.tick(6 * MINUTE);
  await anon.post("/login/email/verify", { otp: lastCode(app) });
  assert.equal((await anon.get("/mypage")).location, "/", "違うコード・期限切れのコードではログインしない");

  const back = async (path: string) => {
    const state = new URL((await anon.post(path)).location ?? assert.fail("LINE へ送られない")).searchParams.get(
      "state",
    );
    return anon.get(`/api/auth/callback/line?error=access_denied&state=${state}`);
  };
  assert.match((await back("/login/line")).location ?? "", /error=access_denied/);
  assert.match(
    (
      await tab.get(
        `/api/auth/callback/google?error=access_denied&state=${new URL((await tab.post("/link/google")).location ?? "").searchParams.get("state")}`,
      )
    ).location ?? "",
    /error/,
    "追加を取り消した",
  );
  assert.equal((await tab.json("/api/auth/passkey/verify-registration", { response: {} })).status, 400);

  app.db.prepare('UPDATE "user" SET "banned" = 1 WHERE "id" = ?').run("u1");
  await providerLogin(t, iphone(app), "line");
  app.db.prepare('UPDATE "user" SET "banned" = 0 WHERE "id" = ?').run("u1");

  // ログインから 2 日たつと、開いたときにセッションを延ばす（ログインではない）。10 分を過ぎた退会は断られる
  t.mock.timers.tick(2 * DAY);
  assert.equal((await tab.get("/mypage")).status, 200);
  assert.notEqual((await tab.json("/api/auth/delete-user", {})).status, 200);
  assert.deepEqual(next(), []);
});

test("退会: 1 行残り、会員が消えたあとも /admin/log?user=<ID> で見られる。1 年を過ぎたら毎日の掃除で消える", async (t) => {
  const { app, tab } = await member(t);
  const next = recorder(app);
  assert.equal((await tab.post("/account/delete")).location, "/?done=deleted");
  assert.deepEqual(rows(app, "user", "id"), []);
  assert.deepEqual(next(), [`account.delete u1 ${DEVICE}`]);

  const admin = await signedInAdmin(app);
  const log = await admin.get("/admin/log?user=u1");
  assert.equal(log.status, 200);
  assert.match(log.text.replace(/<[^>]*>/g, " ").replace(/\s+/g, " "), new RegExp(`退会 \\S+ \\S+ 会員 u1 ${DEVICE}`));

  t.mock.timers.setTime(T0 + 364 * DAY);
  await cleanup(app.bindings.DB);
  assert.equal(rows(app, "auditLog", "id").length, 1, "1 年たつまでは残る");
  t.mock.timers.setTime(T0 + 366 * DAY);
  await cleanup(app.bindings.DB);
  assert.deepEqual(rows(app, "auditLog", "id"), []);
});

/** メールのコードで入ったあと、パスキーでログインしたことにした管理者 */
async function signedInAdmin(app: App) {
  const now = new Date().toISOString();
  app.db
    .prepare(
      'INSERT INTO "adminUser" ("id", "name", "email", "emailVerified", "joinedBefore", "inviteExpiresAt", "createdAt", "updatedAt") VALUES (?, ?, ?, 1, 0, ?, ?, ?)',
    )
    .run("boss", "boss@example.jp", "boss@example.jp", new Date(Date.now() + 60 * MINUTE).toISOString(), now, now);
  const tab = app.browser();
  await tab.post("/admin/login", { email: "boss@example.jp" });
  await app.settle();
  assert.equal((await tab.post("/admin/login/verify", { otp: lastCode(app) })).location, "/admin/passkey");
  app.db
    .prepare(
      'INSERT INTO "adminPasskey" ("id", "publicKey", "userId", "credentialID", "counter", "deviceType", "backedUp") VALUES (?, ?, ?, ?, 0, ?, 1)',
    )
    .run("passkey-boss", "k", "boss", "credential-boss", "multiDevice");
  app.db.exec('UPDATE "adminSession" SET "passkeyId" = \'passkey-boss\'');
  return tab;
}

test("記録に失敗しても会員の操作の結果は変えず、診断ログに audit.write_failed を要求ごとに 1 回出す", async (t) => {
  const errors = t.mock.method(console, "error", () => {});
  const app = startAt(t);
  addMember(app);
  app.hook.before = (sql) => {
    if (/insert into "auditLog"/i.test(sql)) throw new Error("D1 の障害");
  };
  const tab = iphone(app);
  assert.equal((await signIn(app, tab)).location, "/mypage");
  assert.equal(auditFailures(errors.mock.calls).length, 1, "ログイン");
  assert.equal((await tab.get("/mypage")).status, 200, "ログインできている");
  assert.equal((await tab.post("/phone/change", { phone: "09055556666" })).location, "/mypage?done=phone");
  assert.deepEqual(rows(app, "user", "phoneNumber"), [["09055556666"]]);
  assert.equal(auditFailures(errors.mock.calls).length, 2, "電話番号の変更");
  assert.equal((await tab.post("/logout")).location, "/");
  assert.equal((await tab.get("/mypage")).location, "/", "ログアウトできている");
  assert.equal(auditFailures(errors.mock.calls).length, 3, "ログアウト");
  assert.match(auditFailures(errors.mock.calls)[0] ?? "", /"operation":"audit.write"/);
  assert.deepEqual(rows(app, "auditLog", "id"), []);
});

test("行には、メールアドレス・電話番号・お名前・IP アドレス・User-Agent そのものを入れない", async (t) => {
  const app = startApp(t);
  addMember(app);
  const tab = iphone(app);
  await signIn(app, tab);
  await tab.post("/email/change", { email: "new@example.jp" });
  await tab.post("/email/change/verify", { otp: lastCode(app) });
  await tab.post("/phone/change", { phone: "09055556666" });
  await tab.post("/logout");
  const written = JSON.stringify(app.db.prepare('SELECT * FROM "auditLog"').all());
  assert.equal(rows(app, "auditLog", "id").length, 4);
  for (const secret of [
    TARO,
    "new@example.jp",
    "09011112222",
    "09055556666",
    "山田",
    "太郎",
    "192.0.2",
    "Mozilla",
    "Version/18.0",
  ])
    assert.doesNotMatch(written, new RegExp(secret));
});

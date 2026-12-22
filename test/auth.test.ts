// 認証の設定（src/infra/auth.ts）と、LINE・Google からの新規登録（src/infra/social-signup.ts・signup-completion.ts）。
// 実物のアプリ（test/app.ts）を動かし、LINE・Google の応答だけを差し替える
import { previewIcon } from "../src/usecases/preview-icon.ts";
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { APIError } from "better-auth/api";
import { z } from "zod";
import { type App, startApp } from "./app.ts";
import { T0 } from "./helpers.ts";

const { createAuth } = await import("../src/infra/auth.ts");

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const CHROME = "Mozilla/5.0 (Windows NT 10.0) Chrome/140.0 Safari/537.36";
const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Version/18.0 Safari/604.1";
const TARO = "taro@example.jp";
const FORM = {
  familyName: "佐藤",
  givenName: "花子",
  familyNameKana: "サトウ",
  givenNameKana: "ハナコ",
  phone: "07020000001",
};

type Tab = ReturnType<App["browser"]>;
type Provider = "line" | "google";

/** 時計を T0 で止めて、アプリを動かす */
function startAt(t: TestContext, over?: Parameters<typeof startApp>[1]) {
  t.mock.timers.enable({ apis: ["Date"], now: T0 });
  return startApp(t, over);
}

/** 登録が済んだ会員を置く */
const addMember = ({ db }: App, id: string, email: string, verified = 1) =>
  db
    .prepare(
      'INSERT INTO "user" ("id", "name", "email", "emailVerified", "createdAt", "updatedAt", "familyName", "givenName", "familyNameKana", "givenNameKana", "phoneNumber") VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    )
    .run(
      id,
      "山田 太郎",
      email,
      verified,
      at(0),
      at(0),
      "山田",
      "太郎",
      "ヤマダ",
      "タロウ",
      `090${id.padStart(8, "0")}`,
    );
const at = (ms: number) => new Date(T0 + ms).toISOString();

const lastCode = (app: App) =>
  /\d+/.exec(app.mails().at(-1)?.subject.split("コード ")[1] ?? "")?.[0] ?? assert.fail("コードが届かない");

/** メールのコードでログインする */
async function signIn(app: App, tab: Tab, email = TARO) {
  await tab.post("/login/email", { email });
  return tab.post("/login/email/verify", { otp: lastCode(app) });
}

const base64url = (v: object) =>
  btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify(v))))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");

/** LINE・Google が、この人だと返すようにする */
const answerAs = (t: TestContext, profile: object) =>
  t.mock.method(globalThis, "fetch", async () =>
    Response.json({
      access_token: "access-token-value",
      token_type: "Bearer",
      expires_in: 3600,
      id_token: `${base64url({ alg: "none" })}.${base64url(profile)}.x`,
    }),
  );

/** LINE・Google の画面へ送られたあと、同意して戻る */
async function comeBack(tab: Tab, provider: Provider, location: string | null) {
  const state = new URL(location ?? assert.fail("LINE・Google の画面へ送られない")).searchParams.get("state");
  return tab.get(`/api/auth/callback/${provider}?code=code&state=${state}`);
}

/** ログイン画面のボタンから、LINE・Google でログインする */
const signInWith = async (tab: Tab, provider: Provider) =>
  comeBack(tab, provider, (await tab.post(`/login/${provider}`)).location);

const rows = ({ db }: App, table: string, ...columns: string[]) =>
  db
    .prepare(`SELECT * FROM "${table}"`)
    .all()
    .map((r) => columns.map((c) => r[c]));

const setCookie = (res: { headers: Headers }, name: string) =>
  res.headers.getSetCookie().find((c) => c.startsWith(`${name}=`)) ?? assert.fail(`${name} の Cookie を置いていない`);

test("LINE・Google の画面へ送るとき、LINE にはメールアドレスを求めず、Google ではアカウントを選ばせる", async (t) => {
  const tab = startApp(t).browser();
  const params = async (provider: Provider) => {
    const url = new URL((await tab.post(`/login/${provider}`)).location ?? "");
    const p = url.searchParams;
    return [url.host, p.get("client_id"), p.get("scope"), p.get("prompt")];
  };
  assert.deepEqual(await params("line"), ["access.line.me", "line-id", "openid profile", null]);
  assert.deepEqual(await params("google"), [
    "accounts.google.com",
    "google-id",
    "email profile openid",
    "select_account",
  ]);
});

test("鍵が無い LINE・Google は、API を直接呼んでも使えない", async (t) => {
  const tab = startApp(t, { secrets: { line: undefined, google: undefined } }).browser();
  for (const provider of ["line", "google"]) {
    assert.equal((await tab.json("/api/auth/sign-in/social", { provider, callbackURL: "/" })).status, 404, provider);
  }
});

test("LINE・Google の新規登録は、ログイン画面のボタンからだけ始められる（API を直接呼んだだけでは始まらない）", async (t) => {
  t.mock.method(console, "error", () => {});
  const app = startApp(t);
  for (const provider of ["line", "google"] as const) {
    const tab = app.browser();
    answerAs(t, { sub: "S-1", name: "花子", email: "hanako@example.jp", email_verified: true });
    const start = await tab.json("/api/auth/sign-in/social", {
      provider,
      callbackURL: "/mypage",
      disableRedirect: true,
    });
    const { url } = z.object({ url: z.string() }).parse(JSON.parse(start.text));
    const back = await comeBack(tab, provider, url);
    assert.match(back.location ?? "", /[?&]error=signup_disabled/, provider);
    assert.deepEqual([tab.cookies.has("signup"), rows(app, "user", "id")], [false, []]);
  }
});

for (const secure of [false, true]) {
  const prefix = secure ? "__Host-" : "";
  test(`LINE で新規登録する: 戻ったときは会員を作らず、登録の途中の Cookie を渡し、メールアドレスを確かめてから作る（${secure ? "https" : "http"}）`, async (t) => {
    // 登録の期限は DB の時計でも比べるので、今の時刻で止める
    const now = Date.now();
    t.mock.timers.enable({ apis: ["Date"], now });
    const app = startApp(t, secure ? { config: { secure, baseUrl: "https://member.example.jp" } } : {});
    const tab = app.browser();
    answerAs(t, { sub: "U-1", name: "はなこ", email: "line@example.jp" });
    const back = await signInWith(tab, "line");
    assert.match(back.location ?? "", /^\/\?error=SIGNUP_REQUIRED/);
    const cookie = setCookie(back, `${prefix}signup`);
    for (const attr of [/; HttpOnly/i, /; SameSite=Lax/i, /; Path=\/(;|$)/i, /; Max-Age=90000/i]) {
      assert.match(cookie, attr);
    }
    assert.equal(/; Secure/i.test(cookie), secure);
    assert.deepEqual(rows(app, "user", "id"), []);
    const draft = rows(app, "verification", "identifier", "value", "expiresAt", "createdAt").find(([i]) =>
      String(i).startsWith("signup:"),
    );
    // LINE のメールアドレスは使わない
    assert.deepEqual(draft?.slice(1), [
      '{"account":{"providerId":"line","accountId":"U-1"},"username":"はなこ"}',
      new Date(now + 60 * MINUTE).toISOString(),
      new Date(now).toISOString(),
    ]);

    assert.equal((await tab.post("/signup", { ...FORM, email: "hanako@example.jp" })).location, "/signup/verify");
    const done = await tab.post("/signup/verify", { otp: lastCode(app) });
    assert.equal(done.location, "/mypage?done=registered");
    assert.deepEqual(
      rows(app, "user", "email", "emailVerified", "name", "familyName", "givenName", "familyNameKana", "givenNameKana"),
      [["hanako@example.jp", 1, "佐藤 花子", "佐藤", "花子", "サトウ", "ハナコ"]],
    );
    assert.deepEqual(rows(app, "user", "phoneNumber"), [["07020000001"]]);
    const [id] = rows(app, "user", "id").flat();
    assert.deepEqual(rows(app, "account", "providerId", "accountId", "userId"), [["line", "U-1", id]]);
    assert.deepEqual(rows(app, "session", "userId"), [[id]]);
    assert.equal(tab.cookies.has(secure ? "__Secure-better-auth.session_token" : "better-auth.session_token"), true);

    assert.deepEqual(rows(app, "user", "username"), [["はなこ"]]);
    await tab.post("/mypage/public-profile", { username: "猫" });
    // 登録した LINE で、別の端末からログインできる
    const other = app.browser();
    assert.equal((await signInWith(other, "line")).location, "/mypage");
    assert.deepEqual(rows(app, "user", "username"), [["猫"]]);
    assert.equal(other.cookies.has(`${prefix}signup`), false, "ログインでは、登録の途中にしない");
    assert.equal(rows(app, "session", "userId").length, 2);
  });
}

for (const profile of [
  { email: "hanako@gmail.com", email_verified: true },
  { email: "hanako@example.jp", email_verified: true, hd: "example.jp" },
  { email: "hanako@example.jp", email_verified: true },
  { email: "hanako@example.jp", email_verified: false },
]) {
  test(`Google 新規登録は自社のコードで修正後の宛先を確かめるまで完了しない ${JSON.stringify(profile)}`, async (t) => {
    const app = startApp(t);
    const tab = app.browser();
    answerAs(t, { sub: "G-1", given_name: "花子", family_name: "佐藤", ...profile });
    await signInWith(tab, "google");
    const form = await tab.get("/signup");
    assert.ok(form.text.includes(`value="${profile.email}"`));
    assert.match(form.text, /value="佐藤"/);
    assert.doesNotMatch(form.text, /確認済み/);
    const email = "corrected@example.jp";
    assert.equal((await tab.post("/signup", { ...FORM, email })).location, "/signup/verify");
    assert.equal(app.mails()[0]?.to, email);
    const otp = lastCode(app);
    assert.equal((await tab.post("/signup/verify", { otp: otp === "111111" ? "222222" : "111111" })).status, 400);
    for (const table of ["user", "account", "session"]) assert.deepEqual(rows(app, table, "id"), []);
    assert.equal((await tab.post("/signup/verify", { otp })).location, "/mypage?done=registered");
    assert.deepEqual(rows(app, "user", "email", "emailVerified"), [[email, 1]]);
    assert.equal((await signInWith(app.browser(), "google")).location, "/mypage");
    const [token] = rows(app, "account", "accessToken").flat();
    assert.match(String(token), /^[0-9a-f]{40,}$/);
  });
}

test("Google 自動連携は双方が確認済みで Gmail または Workspace の場合のみ", async (t) => {
  t.mock.method(console, "error", () => {});
  for (const [email, verified, hd, local, allow] of [
    ["taro@gmail.com", true, undefined, 1, true],
    [TARO, true, "example.jp", 1, true],
    [TARO, true, undefined, 1, false],
    [TARO, true, "  ", 1, false],
    [TARO, true, "", 1, false],
    ["taro@gmail.com.example.jp", true, undefined, 1, false],
    ["taro@gmail.com", false, undefined, 1, false],
    [TARO, false, "example.jp", 1, false],
    [TARO, true, "example.jp", 0, false],
  ] as const) {
    const app = startApp(t);
    addMember(app, "1", email, local);
    answerAs(t, { sub: "G-1", email, email_verified: verified, hd });
    assert.match(
      (await signInWith(app.browser(), "google")).location ?? "",
      allow ? /^\/mypage$/ : /^\/\?error=account_not_linked/,
    );
    assert.deepEqual(rows(app, "account", "providerId", "accountId", "userId"), allow ? [["google", "G-1", "1"]] : []);
    assert.equal(rows(app, "user", "id").length, 1);
  }
});

test("マイページからの追加: メールアドレスが違っていても追加でき、最後の 1 つも外せる（残るログイン方法は画面が確かめる）", async (t) => {
  const app = startApp(t);
  addMember(app, "1", TARO);
  const tab = app.browser();
  await signIn(app, tab);
  await tab.post("/mypage/public-profile", { username: "犬" });
  const notificationsBeforeLinking = app
    .mails()
    .filter((mail) => mail.subject === "【テスト会員】会員情報を変更しました").length;
  for (const [provider, profile] of [
    ["line", { sub: "U-1", name: "太郎" }],
    ["google", { sub: "G-1", email: "other@example.jp", email_verified: true }],
  ] as const) {
    answerAs(t, profile);
    const back = await comeBack(tab, provider, (await tab.post(`/link/${provider}`)).location);
    assert.doesNotMatch(back.location ?? "", /error/);
    assert.deepEqual(rows(app, "user", "username"), [["犬"]]);
    await app.settle();
    assert.equal(
      app.mails().filter((mail) => mail.subject === "【テスト会員】会員情報を変更しました").length,
      notificationsBeforeLinking + (provider === "line" ? 1 : 2),
      `${provider} の追加を確認済みメールアドレスへ通知する`,
    );
    assert.equal((await signInWith(app.browser(), provider)).location, "/mypage");
    assert.deepEqual(rows(app, "user", "username"), [["犬"]]);
  }
  assert.deepEqual(rows(app, "account", "providerId", "accountId", "userId"), [
    ["line", "U-1", "1"],
    ["google", "G-1", "1"],
  ]);
  assert.deepEqual(rows(app, "user", "email"), [[TARO]]);
  for (const provider of ["line", "google"]) await tab.post(`/unlink/${provider}`);
  assert.deepEqual(rows(app, "account", "id"), []);
});

test("新規登録の完了: ほかで先に使われたアカウント・メールアドレス・電話番号なら、会員を作らずに知らせる", async (t) => {
  const app = startApp(t);
  addMember(app, "1", TARO);
  app.db
    .prepare(
      'INSERT INTO "account" ("id", "accountId", "providerId", "userId", "createdAt", "updatedAt") VALUES (?, ?, ?, ?, ?, ?)',
    )
    .run("a1", "U-1", "line", "1", at(0), at(0));
  const { api } = createAuth(app.bindings, app.context, previewIcon);
  const body = { ...FORM, email: "hanako@example.jp", phoneNumber: FORM.phone };
  const complete = (over: object) => api.completeSignUp({ body: { ...body, ...over } });
  const account = { providerId: "line", accountId: "U-1" } as const;
  const fails = (over: object, code: string, message: string) =>
    assert.rejects(complete(over), (e: unknown) => {
      assert.ok(e instanceof APIError);
      assert.deepEqual([e.status, e.body?.code, e.body?.message], ["CONFLICT", code, message]);
      return true;
    });
  app.hook.before = (sql) => assert.doesNotMatch(sql, /^insert/i, "先に使われていると分かっていれば、作り始めない");
  await fails({ account }, "SIGNUP_ACCOUNT_TAKEN", "Account already registered");
  app.hook.before = () => {};
  await fails({ email: TARO }, "SIGNUP_EMAIL_TAKEN", "Email already registered");
  await fails({ phoneNumber: "09000000001" }, "SIGNUP_PHONE_TAKEN", "Phone already registered");
  assert.equal(rows(app, "user", "id").length, 1);

  // 会員を作った後に、同じアカウントを先に付けられた
  app.hook.before = (sql) => {
    if (!/^insert into "account"/i.test(sql)) return;
    app.hook.before = () => {};
    app.db.prepare('UPDATE "account" SET "accountId" = ?').run("U-2");
  };
  await fails({ account: { ...account, accountId: "U-2" } }, "SIGNUP_ACCOUNT_TAKEN", "Account already registered");
  assert.equal(rows(app, "user", "id").length, 1, "ログイン方法の無い会員を残さない");

  // ほかの理由の失敗は、そのまま伝える
  for (const table of ["user", "account"]) {
    app.hook.before = (sql) => {
      if (new RegExp(`^insert into "${table}"`, "i").test(sql)) throw new Error("D1 の障害");
    };
    await assert.rejects(complete({ account: { ...account, accountId: "U-3" } }), /D1 の障害/);
    assert.equal(rows(app, "user", "id").length, 1);
  }
  app.hook.before = () => {};
  await assert.rejects(complete({ account: { providerId: "line", accountId: "" } }));
  const existing = rows(app, "user", "id").flat();
  const created = await complete({});
  // 作った会員の ID を返す（LINE・Google の画像を、その会員のアイコンに取り込むため）
  assert.deepEqual(created, {
    ok: true,
    userId: rows(app, "user", "id")
      .flat()
      .find((id) => !existing.includes(id)),
  });
  await assert.rejects(complete({ account: { providerId: "other", accountId: "x" } }));
  assert.equal(rows(app, "user", "id").length, 2);
});

test("重要な操作の API は、ログインから 10 分を過ぎたら断る（画面を通さずに呼んでも）", async (t) => {
  const app = startAt(t);
  addMember(app, "1", TARO);
  const tab = app.browser();
  await signIn(app, tab);
  const { api } = createAuth(app.bindings, app.context, previewIcon);
  const headers = () => new Headers({ cookie: [...tab.cookies].map(([k, v]) => `${k}=${v}`).join("; ") });
  const calls: Record<string, () => Promise<unknown>> = {
    "/link-social": () => api.linkSocialAccount({ body: { provider: "line", callbackURL: "/" }, headers: headers() }),
    "/passkey/delete-passkey": () => api.deletePasskey({ body: { id: "x" }, headers: headers() }),
    "/change-email": () => api.changeEmail({ body: { newEmail: "new@example.jp" }, headers: headers() }),
    "/email-otp/request-email-change": () =>
      api.requestEmailChangeEmailOTP({ body: { newEmail: "new@example.jp" }, headers: headers() }),
    "/email-otp/change-email": () =>
      api.changeEmailEmailOTP({ body: { newEmail: "new@example.jp", otp: "000000" }, headers: headers() }),
  };
  const codeOf = (call: () => Promise<unknown>) =>
    call().then(
      () => null,
      (e: unknown) => (e instanceof APIError ? [e.status, e.body?.code, e.body?.message] : assert.fail(String(e))),
    );
  t.mock.timers.setTime(T0 + 10 * MINUTE - 1);
  for (const [path, call] of Object.entries(calls)) {
    assert.notEqual((await codeOf(call))?.[1], "SESSION_NOT_FRESH", path);
  }
  t.mock.timers.setTime(T0 + 10 * MINUTE);
  for (const [path, call] of Object.entries(calls)) {
    assert.deepEqual(await codeOf(call), ["FORBIDDEN", "SESSION_NOT_FRESH", "Session is not fresh"], path);
  }
  // 対象でない API は、10 分を過ぎても使える
  const session = z.object({ user: z.object({ id: z.string() }) });
  assert.equal(session.parse(await api.getSession({ headers: headers() })).user.id, "1");
  assert.equal((await tab.get("/api/auth/list-accounts")).status, 200);
  // ログインしていなければ、Better Auth が断る
  tab.cookies.clear();
  assert.notEqual((await codeOf(calls["/link-social"] ?? assert.fail()))?.[1], "SESSION_NOT_FRESH");
});

test("退会・連携の解除は、Better Auth も 10 分のあいだだけ受け付ける", async (t) => {
  const app = startAt(t);
  addMember(app, "1", TARO);
  const tab = app.browser();
  await signIn(app, tab);
  t.mock.timers.setTime(T0 + 10 * MINUTE + 1000);
  assert.notEqual((await tab.json("/api/auth/delete-user", {})).status, 200);
  assert.equal(rows(app, "user", "id").length, 1);
  t.mock.timers.setTime(T0 + 9 * MINUTE);
  assert.equal((await tab.json("/api/auth/delete-user", {})).status, 200);
  assert.deepEqual(rows(app, "user", "id"), []);
});

test("失敗したパスキー削除では、会員情報の変更通知を送らない", async (t) => {
  const app = startAt(t);
  addMember(app, "1", TARO);
  const tab = app.browser();
  await signIn(app, tab);

  const failed = await tab.json("/api/auth/passkey/delete-passkey", { id: "missing" });
  assert.ok(failed.status >= 400);
  await app.settle();
  assert.equal(app.mails().filter((mail) => mail.subject === "【テスト会員】会員情報を変更しました").length, 0);
});

test("画面から呼ぶだけの API は、/api/auth では受け付けない", async (t) => {
  const { DISABLED_PATHS } = await import("../src/infra/disabled-paths.ts");
  const app = startApp(t);
  const tab = app.browser();
  // 画面から呼ぶ 12 と、画面が使わないセッションを消す API 2、admin プラグイン（会員の利用停止にだけ使う）の API 15
  assert.equal(DISABLED_PATHS.length, 29);
  assert.ok(DISABLED_PATHS.includes("/update-user"));
  for (const path of ["/revoke-session", "/revoke-sessions"]) assert.ok(DISABLED_PATHS.includes(path), path);
  for (const path of ["/admin/ban-user", "/admin/unban-user", "/admin/impersonate-user", "/admin/remove-user"]) {
    assert.ok(DISABLED_PATHS.includes(path), path);
  }
  assert.ok(DISABLED_PATHS.includes("/signup/complete"));
  for (const path of DISABLED_PATHS) {
    const body = { email: TARO, newEmail: TARO, otp: "000000", type: "sign-in" };
    assert.equal((await tab.json(`/api/auth${path}`, body)).status, 404, path);
  }
  assert.deepEqual(app.mails(), []);
});

test("ログイン状態は 60 日で、使っていれば 1 日ごとに延びる。延びただけでは、端末の記録を変えない", async (t) => {
  const app = startAt(t);
  addMember(app, "1", TARO);
  const tab = app.browser();
  await signIn(app, tab);
  const expires = () => rows(app, "session", "expiresAt").flat();
  assert.deepEqual(expires(), [at(60 * DAY)]);
  t.mock.timers.setTime(T0 + DAY - 1);
  await tab.get("/api/auth/get-session");
  assert.deepEqual(expires(), [at(60 * DAY)]);
  t.mock.timers.setTime(T0 + DAY);
  await tab.get("/api/auth/get-session");
  assert.deepEqual(expires(), [at(61 * DAY)]);
  assert.deepEqual(rows(app, "knownDevice", "lastSeenAt"), [[at(0)]]);
});

test("端末の記録: 最初の端末は知らせず、別の端末からのログインは、地域と端末の名前を入れて 1 度だけ知らせる", async (t) => {
  const app = startAt(t);
  addMember(app, "1", TARO);
  const pc = app.browser();
  pc.headers.set("user-agent", CHROME);
  const first = await signIn(app, pc);
  await app.settle();
  const cookie = setCookie(first, "mdev");
  assert.match(cookie, /^mdev=[A-Za-z0-9_-]{43};/);
  for (const attr of [/; HttpOnly/i, /; SameSite=Lax/i, /; Path=\/(;|$)/i, /; Max-Age=34560000/i]) {
    assert.match(cookie, attr);
  }
  assert.doesNotMatch(cookie, /; Secure/i);
  const columns = ["userId", "label", "firstSeenAt", "lastSeenAt", "notifiedAt"];
  assert.deepEqual(rows(app, "knownDevice", ...columns), [["1", "Windows・Chrome", at(0), at(0), null]]);

  const phone = app.browser();
  phone.headers.set("user-agent", IPHONE);
  phone.from.cf = { country: "JP", regionCode: "13" };
  t.mock.timers.setTime(T0 + 2 * MINUTE);
  await signIn(app, phone);
  await app.settle();
  const notices = () => app.mails().filter((m) => m.subject.includes("新しい端末"));
  assert.equal(notices().length, 1);
  assert.equal(notices()[0]?.to, TARO);
  assert.match(
    notices()[0]?.text ?? "",
    /日時：2026年12月11日 09:02（日本時間）\n端末：iPhone・Safari\n地域：東京都付近/,
  );
  assert.deepEqual(rows(app, "knownDevice", ...columns)[1], [
    "1",
    "iPhone・Safari",
    at(120_000),
    at(120_000),
    at(120_000),
  ]);

  // 知っている端末なら、最後に使った日時と名前だけを書き換える
  t.mock.timers.setTime(T0 + 5 * MINUTE);
  phone.headers.set("user-agent", CHROME);
  await signIn(app, phone);
  await app.settle();
  assert.equal(notices().length, 1);
  assert.deepEqual(rows(app, "knownDevice", ...columns), [
    ["1", "Windows・Chrome", at(0), at(0), null],
    ["1", "Windows・Chrome", at(120_000), at(300_000), at(120_000)],
  ]);
});

test("端末の記録: ログインから 60 秒までの要求だけを、ログインの続きとして扱う（今のログイン状態を渡す API でも）", async (t) => {
  const app = startAt(t);
  addMember(app, "1", TARO);
  const tab = app.browser();
  await signIn(app, tab);
  for (const [ms, seen] of [
    [60_000, 60_000],
    [60_001, 60_000],
  ] as const) {
    t.mock.timers.setTime(T0 + ms);
    // HTTP からは閉じたため、既存セッションを再発行するサーバー API でフックを通す
    const { api } = createAuth(app.bindings, app.context, previewIcon);
    const headers = new Headers({ cookie: [...tab.cookies].map(([k, v]) => k + "=" + v).join("; ") });
    await api.updateUser({ headers, body: { name: "太郎" } });
    assert.deepEqual(rows(app, "knownDevice", "lastSeenAt"), [[at(seen)]], String(ms));
  }
});

test("端末の Cookie: 形の正しくない値は使わず、作り直す。https では Secure を付け、__Host- で始める", async (t) => {
  const app = startAt(t, { config: { secure: true, baseUrl: "https://member.example.jp" } });
  addMember(app, "1", TARO);
  const good = "a".repeat(32);
  let minutes = 0;
  for (const [value, kept] of [
    ["a".repeat(31), false],
    ["a".repeat(65), false],
    [`${good}!`, false],
    [`!${good}`, false],
    [good, true],
    [`A9_-${"b".repeat(60)}`, true],
  ] as const) {
    t.mock.timers.setTime(T0 + (minutes += 61) * MINUTE);
    const tab = app.browser();
    tab.cookies.set("__Host-mdev", value);
    const cookie = setCookie(await signIn(app, tab), "__Host-mdev");
    assert.match(cookie, /; Secure/i);
    assert.equal(cookie.startsWith(`__Host-mdev=${value};`), kept, value);
  }
});

test("認証 API はコールバックの誤りも端末記録の例外も標準ログに漏らさない", async (t) => {
  const app = startAt(t);
  addMember(app, "1", TARO);
  app.db
    .prepare(
      'INSERT INTO "account" ("id", "accountId", "providerId", "userId", "createdAt", "updatedAt") VALUES (?, ?, ?, ?, ?, ?)',
    )
    .run("a1", "U-1", "line", "1", at(0), at(0));
  answerAs(t, { sub: "U-1", name: "太郎" });
  const errors = t.mock.method(console, "error", () => {});
  const warnings = t.mock.method(console, "warn", () => {});
  const logs = t.mock.method(console, "log", () => {});
  const tab = app.browser();
  const invalid = await tab.get("/api/auth/callback/line?code=123456");
  assert.equal(invalid.status, 302);
  assert.equal(invalid.location, "/?error=state_not_found");
  let failed = false;
  app.hook.before = (sql) => {
    if (sql.includes('FROM "knownDevice"')) {
      failed = true;
      throw new Error("dummy@example.jp https://example.invalid/secret?code=123456");
    }
  };
  const res = await signInWith(tab, "line");
  await app.settle();
  assert.ok(failed);
  assert.deepEqual([res.status, res.location, res.text], [500, null, ""]);
  assert.deepEqual([warnings.mock.callCount(), logs.mock.callCount(), errors.mock.callCount()], [0, 0, 1]);
  const args = errors.mock.calls[0]?.arguments ?? [];
  assert.equal(args.length, 1);
  const line = String(args[0]);
  const id = /"operation_id":"([0-9a-f-]{36})"/.exec(line)?.[1];
  assert.ok(id);
  assert.deepEqual(JSON.parse(line), {
    schema_version: 1,
    timestamp: at(0),
    operation_id: id,
    severity: "ERROR",
    service: "member-auth",
    phase: "http",
    event: "http.failed",
    operation: "unknown",
    reason: "unexpected",
    http_status: 500,
  });
});

test("新しい端末の知らせ: メールアドレスが未確認か、内部用か、送れない設定なら送らない。会員ごとに 1 時間 3 通まで", async (t) => {
  const start = (config?: Parameters<typeof startApp>[1]) => {
    const app = startApp(t, config);
    addMember(app, "1", TARO);
    // 最初の端末は済んでいることにする
    app.db
      .prepare(
        'INSERT INTO "knownDevice" ("id", "userId", "deviceIdHash", "label", "firstSeenAt", "lastSeenAt") VALUES (?, ?, ?, ?, ?, ?)',
      )
      .run("d1", "1", "x", "", at(0), at(0));
    app.db
      .prepare(
        'INSERT INTO "account" ("id", "accountId", "providerId", "userId", "createdAt", "updatedAt") VALUES (?, ?, ?, ?, ?, ?)',
      )
      .run("a1", "U-1", "line", "1", at(0), at(0));
    return app;
  };
  t.mock.timers.enable({ apis: ["Date"], now: T0 });
  answerAs(t, { sub: "U-1", name: "太郎" });
  const loginOnce = async (app: App) => {
    const before = rows(app, "knownDevice", "id").length;
    assert.equal((await signInWith(app.browser(), "line")).location, "/mypage");
    await app.settle();
    assert.equal(rows(app, "knownDevice", "id").length, before + 1);
  };
  const app = start();
  for (const expected of [1, 2, 3, 3]) {
    await loginOnce(app);
    assert.equal(app.mails().length, expected);
  }
  assert.equal(rows(app, "throttle", "key", "count").find(([k]) => k === "notify:1")?.[1], 3);
  t.mock.timers.setTime(T0 + 60 * MINUTE);
  await loginOnce(app);
  assert.equal(app.mails().length, 4);

  for (const change of [
    `UPDATE "user" SET "emailVerified" = 0`,
    `UPDATE "user" SET "email" = 'line-1@noemail.invalid'`,
  ]) {
    const quiet = start();
    quiet.db.exec(change);
    await loginOnce(quiet);
    assert.deepEqual([quiet.mails(), rows(quiet, "throttle", "key")], [[], []], change);
  }
  const errors = t.mock.method(console, "error", () => {});
  const off = start({ config: { mail: { transport: "off" } } });
  await loginOnce(off);
  assert.deepEqual([errors.mock.callCount(), rows(off, "throttle", "key")], [0, []]);

  // 送れなくてもログインは続く
  t.mock.restoreAll();
  answerAs(t, { sub: "U-1", name: "太郎" });
  const failed = t.mock.method(console, "error", () => {});
  const broken = start({
    config: { mail: { transport: "ses", region: "ap-northeast-1", from: "no-reply@example.jp" } },
  });
  await loginOnce(broken);
  assert.match(String(failed.mock.calls[0]?.arguments[0]), /notification\.send_failed/);
  assert.match(String(failed.mock.calls[0]?.arguments[0]), /"phase":"background"/);
  assert.doesNotMatch(JSON.stringify(failed.mock.calls[0]?.arguments), /メール送信が設定されていません/);
});

test("新しい端末の知らせの地域: 画面から渡されたヘッダーの値を読む。読めなければ地域を入れない", async (t) => {
  for (const [header, region] of [
    [encodeURIComponent("大阪府"), "大阪府"],
    [encodeURIComponent("あ".repeat(41)), "あ".repeat(40)],
    ["%E3%81", null],
    ["", null],
    [null, null],
  ] as const) {
    const app = startApp(t);
    addMember(app, "1", TARO);
    const { api } = createAuth(app.bindings, app.context, previewIcon);
    for (const headers of [new Headers(), new Headers(header === null ? {} : { "x-app-region": header })]) {
      await api.sendVerificationOTP({ body: { email: TARO, type: "sign-in" } });
      await app.settle();
      await api.signInEmailOTP({ body: { email: TARO, otp: lastCode(app) }, headers });
    }
    await app.settle();
    const text = app.mails().at(-1)?.text ?? "";
    assert.match(text, /端末：不明な端末/);
    assert.equal(/地域：(.*)付近/.exec(text)?.[1] ?? null, region, String(header));
  }
});

test("新しい端末の知らせの地域: 外から /api/auth を直接呼ぶときのヘッダーは信じない", async (t) => {
  const app = startApp(t);
  addMember(app, "1", TARO);
  app.db
    .prepare(
      'INSERT INTO "account" ("id", "accountId", "providerId", "userId", "createdAt", "updatedAt") VALUES (?, ?, ?, ?, ?, ?)',
    )
    .run("a1", "U-1", "line", "1", at(0), at(0));
  answerAs(t, { sub: "U-1", name: "太郎" });
  await signInWith(app.browser(), "line");
  const tab = app.browser();
  tab.headers.set("x-app-region", encodeURIComponent("大阪府"));
  await signInWith(tab, "line");
  await app.settle();
  assert.equal(app.mails().length, 1);
  assert.doesNotMatch(app.mails()[0]?.text ?? "", /地域/);
});

test("確認コード: 6 桁で、ハッシュだけを置き、5 分で切れ、3 回間違えると使えなくなる", async (t) => {
  const app = startAt(t);
  addMember(app, "1", TARO);
  const tab = app.browser();
  const verify = async (otp: string) => (await tab.post("/login/email/verify", { otp })).location;
  const wrong = (code: string) => String((Number(code) + 1) % 1_000_000).padStart(6, "0");

  await tab.post("/login/email", { email: TARO });
  const first = lastCode(app);
  assert.match(first, /^\d{6}$/);
  assert.deepEqual(rows(app, "verification", "expiresAt"), [[at(5 * MINUTE)]]);
  assert.equal(rows(app, "verification", "value").flat().join().includes(first), false);
  for (let i = 0; i < 2; i++) assert.notEqual(await verify(wrong(first)), "/mypage");
  assert.equal(await verify(first), "/mypage");

  t.mock.timers.setTime(T0 + 10 * MINUTE);
  await tab.post("/login/email", { email: TARO });
  const second = lastCode(app);
  for (let i = 0; i < 3; i++) assert.notEqual(await verify(wrong(second)), "/mypage");
  assert.notEqual(await verify(second), "/mypage");

  t.mock.timers.setTime(T0 + 20 * MINUTE);
  await tab.post("/login/email", { email: TARO });
  t.mock.timers.setTime(T0 + 25 * MINUTE + 1);
  assert.notEqual(await verify(lastCode(app)), "/mypage");
});

test("確認コードを送る関数は、送信の終わりを待ち、送れなければ例外にする。前に控えた送信の失敗は引きずらない", async (t) => {
  t.mock.method(console, "error", () => {});
  const app = startApp(t, { config: { mail: { transport: "mailpit", url: "http://localhost:8025", from: "a@b.jp" } } });
  const sent: string[] = [];
  const respond = (res: () => Promise<Response>) => t.mock.method(globalThis, "fetch", res);
  const auth = createAuth(app.bindings, app.context, previewIcon);
  const send = () => auth.api.sendVerificationOTP({ body: { email: TARO, type: "sign-in" } });
  respond(async () => {
    await new Promise((resolve) => setImmediate(resolve));
    sent.push("送った");
    return new Response("{}");
  });
  await auth.sendCode(send);
  assert.deepEqual(sent, ["送った"]);

  respond(async () => new Response("", { status: 500 }));
  await assert.rejects(auth.sendCode(send), /Mailpit への送信に失敗しました（500）/);
  await assert.rejects(
    auth.sendCode(async () => {
      await send();
      throw new Error("API の失敗");
    }),
    /API の失敗/,
  );
  respond(async () => new Response("{}"));
  await auth.sendCode(send);
  await auth.sendCode(async () => {});
});

test("認証の API の回数制限: 同じ IP アドレスから 1 分に 60 回まで（記録は DB に置く）。ほかの IP アドレスには影響しない", async (t) => {
  const app = startAt(t);
  const tab = app.browser();
  const status = async () => (await tab.get("/api/auth/ok")).status;
  for (let i = 0; i < 60; i++) assert.equal(await status(), 200);
  assert.equal(await status(), 429);
  assert.deepEqual(rows(app, "rateLimit", "count"), [[60]]);
  assert.match(String(rows(app, "rateLimit", "key")[0]?.[0]), /192\.0\.2\.1/);
  tab.headers.set("cf-connecting-ip", "192.0.2.2");
  assert.equal(await status(), 200);
  tab.headers.delete("cf-connecting-ip");
  t.mock.timers.setTime(T0 + 59_999);
  assert.equal(await status(), 429);
  t.mock.timers.setTime(T0 + 60_001);
  assert.equal(await status(), 200);
});

test("LINE・Google の途中で失敗したら、このサイトのトップへ戻す", async (t) => {
  t.mock.method(console, "error", () => {});
  const tab = startApp(t).browser();
  const back = await tab.get("/api/auth/callback/line?code=x");
  assert.match(back.location ?? "", /^\/\?error=state_not_found$/);
});

test("ほかのサイトからの要求と、ほかのサイトへの戻り先は受け付けない", async (t) => {
  t.mock.method(console, "error", () => {});
  const tab = startApp(t).browser();
  const callbackURL = "https://evil.example/";
  const res = await tab.json("/api/auth/sign-in/social", { provider: "line", callbackURL });
  assert.equal(res.status, 403);
  assert.equal((await tab.json("/api/auth/sign-in/social", { provider: "line", callbackURL: "/mypage" })).status, 200);
});

test("パスキーの登録: このサイトの名前とドメインで、端末に残る・本人を確かめるパスキーを求める", async (t) => {
  const app = startApp(t);
  addMember(app, "1", TARO);
  const tab = app.browser();
  await signIn(app, tab);
  const selection = z.object({ residentKey: z.string(), userVerification: z.string() });
  const options = z
    .object({ rp: z.object({ name: z.string(), id: z.string() }), authenticatorSelection: selection })
    .parse(JSON.parse((await tab.get("/api/auth/passkey/generate-register-options")).text));
  assert.deepEqual(options.rp, { name: "テスト会員", id: "localhost" });
  assert.deepEqual(options.authenticatorSelection, { residentKey: "required", userVerification: "required" });
});

test("新規登録の完了は、/api/auth で受け付けない印（SERVER_ONLY）を付ける", async () => {
  const { signUpCompletion } = await import("../src/infra/signup-completion.ts");
  assert.equal(signUpCompletion.endpoints.completeSignUp.options.metadata.SERVER_ONLY, true);
});

test("LINE でログインしても、内部用のメールアドレスを確認済みにしない", async (t) => {
  const app = startApp(t);
  addMember(app, "1", "line-u-1@noemail.invalid", 0);
  app.db
    .prepare(
      'INSERT INTO "account" ("id", "accountId", "providerId", "userId", "createdAt", "updatedAt") VALUES (?, ?, ?, ?, ?, ?)',
    )
    .run("a1", "u-1", "line", "1", at(0), at(0));
  answerAs(t, { sub: "u-1", name: "太郎" });
  await signInWith(app.browser(), "line");
  assert.equal(rows(app, "session", "userId").length, 1);
  assert.deepEqual(rows(app, "user", "emailVerified"), [[0]]);
});

test("お名前・読み・電話番号は、/api/auth/update-user では変えられない", async (t) => {
  const app = startApp(t);
  addMember(app, "1", TARO);
  const tab = app.browser();
  await signIn(app, tab);
  const before = rows(app, "user", "familyName", "givenName", "familyNameKana", "givenNameKana", "phoneNumber");
  for (const field of ["familyName", "givenName", "familyNameKana", "givenNameKana", "phoneNumber"]) {
    assert.equal((await tab.json("/api/auth/update-user", { [field]: "x" })).status, 404, field);
  }
  assert.deepEqual(
    rows(app, "user", "familyName", "givenName", "familyNameKana", "givenNameKana", "phoneNumber"),
    before,
  );
});

test("メールアドレスの変更: 新しいアドレスに届いたコードで変える", async (t) => {
  const app = startApp(t);
  addMember(app, "1", TARO);
  const tab = app.browser();
  await signIn(app, tab);
  await tab.post("/email/change", { email: "new@example.jp" });
  assert.equal(app.mails().at(-1)?.to, "new@example.jp");
  assert.deepEqual(rows(app, "user", "email"), [[TARO]]);
  await tab.post("/email/change/verify", { otp: lastCode(app) });
  assert.deepEqual(rows(app, "user", "email", "emailVerified"), [["new@example.jp", 1]]);
});

test("確認コードと通知のメールは、応答の後も送り終わるまで続くよう、実行環境に渡す", async (t) => {
  const app = startApp(t, { config: { mail: { transport: "mailpit", url: "http://localhost:8025", from: "a@b.jp" } } });
  addMember(app, "1", TARO);
  app.db
    .prepare(
      'INSERT INTO "knownDevice" ("id", "userId", "deviceIdHash", "label", "firstSeenAt", "lastSeenAt") VALUES (?, ?, ?, ?, ?, ?)',
    )
    .run("d1", "1", "x", "", at(0), at(0));
  const arrived: string[] = [];
  t.mock.method(globalThis, "fetch", async (_: string, init: RequestInit) => {
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.ok(typeof init.body === "string");
    arrived.push(z.object({ Subject: z.string() }).parse(JSON.parse(init.body)).Subject);
    return new Response("{}");
  });
  const { api } = createAuth(app.bindings, app.context, previewIcon);
  await api.sendVerificationOTP({ body: { email: TARO, type: "sign-in" } });
  assert.deepEqual(arrived, []);
  await app.settle();
  const otp = /\d{6}/.exec(arrived[0] ?? "")?.[0] ?? assert.fail("コードが届かない");
  // 要求の情報（ヘッダー）が無い呼び出しでも、端末を記録して知らせる
  await api.signInEmailOTP({ body: { email: TARO, otp } });
  assert.equal(arrived.length, 1);
  await app.settle();
  assert.match(arrived[1] ?? "", /新しい端末/);
});

test("LINE の新規登録で、ほかの会員のメールアドレスを入れたら、コードの代わりにお知らせを送り、画面はコードを送ったときと同じにする", async (t) => {
  const app = startApp(t);
  addMember(app, "1", TARO);
  const tab = app.browser();
  answerAs(t, { sub: "U-1", name: "はなこ" });
  await signInWith(tab, "line");
  assert.equal((await tab.post("/signup", { ...FORM, email: TARO })).location, "/signup/verify");
  const mail = app.mails().at(-1);
  assert.deepEqual([mail?.to, mail?.subject], [TARO, "【テスト会員】会員登録についてのお知らせ"]);
  assert.match(mail?.text ?? "", /マイページで LINE を追加してください/);
  const res = await tab.post("/signup/verify", { otp: "123456" });
  assert.equal(res.status, 400);
  assert.match(res.text, /コードが違います。もう一度入力してください。/);
  assert.deepEqual(rows(app, "user", "id"), [["1"]]);
});

test("新規登録のお知らせを送れなければ、画面で知らせ、ログに出す", async (t) => {
  const app = startApp(t);
  addMember(app, "1", TARO);
  const tab = app.browser();
  answerAs(t, { sub: "U-1", name: "はなこ" });
  await signInWith(tab, "line");
  const errors = t.mock.method(console, "error", () => {});
  t.mock.method(console, "log", () => {
    throw new Error("送信の障害");
  });
  const res = await tab.post("/signup", { ...FORM, email: TARO });
  assert.equal(res.status, 400);
  assert.ok(errors.mock.calls.some((c) => String(c.arguments[0]).includes("code.send_failed")));
});

test("利用を停止した会員は、メールのコードでも LINE・Google でも、本人を確かめた後にログインできず、停止とお問い合わせ先を知る", async (t) => {
  const app = startAt(t, { config: { supportUrl: "mailto:support@example.jp" } });
  addMember(app, "1", TARO);
  const now = new Date(T0).toISOString();
  for (const providerId of ["line", "google"]) {
    app.db
      .prepare(
        'INSERT INTO "account" ("id", "accountId", "providerId", "userId", "createdAt", "updatedAt") VALUES (?, ?, ?, ?, ?, ?)',
      )
      .run(providerId, `sub-${providerId}`, providerId, "1", now, now);
  }
  app.db.prepare('UPDATE "user" SET "banned" = 1 WHERE "id" = ?').run("1");
  const SUSPENDED = /利用を停止しています[^<]*<a href="mailto:support@example.jp">/;
  const tab = app.browser();
  const byCode = await signIn(app, tab);
  assert.equal(byCode.location, "/?error=BANNED_USER");
  assert.match((await tab.get("/?error=BANNED_USER")).text, SUSPENDED);
  for (const provider of ["line", "google"] as const) {
    answerAs(t, { sub: `sub-${provider}`, name: "太郎", email: TARO, email_verified: true });
    const back = await signInWith(tab, provider);
    assert.match(back.location ?? "", /^\/\?error=BANNED_USER/, provider);
    assert.match((await tab.get(back.location ?? "")).text, SUSPENDED, provider);
  }
  assert.deepEqual(rows(app, "session", "userId"), [], "ログインの状態を作らない");
  // 本人を確かめる前（コードを送るまで）は、停止を知らせない
  const before = await app.browser().post("/login/email", { email: TARO });
  assert.doesNotMatch(before.text ?? "", /停止/);
});

test("利用を停止した会員には、Google の自動のつなぎ込みでもログイン方法を足さず、追加の通知も送らない", async (t) => {
  const app = startAt(t, { config: { supportUrl: "mailto:support@example.jp" } });
  addMember(app, "1", TARO);
  app.db.prepare('UPDATE "user" SET "banned" = 1 WHERE "id" = ?').run("1");
  const sent = app.mails().length;
  // 会員の確認済みのアドレスと同じ、Workspace の確認済みのアドレス（自動でつなぐ条件を満たす）
  answerAs(t, { sub: "google-new", name: "太郎", email: TARO, email_verified: true, hd: "example.jp" });
  const back = await signInWith(app.browser(), "google");
  await app.settle();
  assert.match(back.location ?? "", /^\/\?error=BANNED_USER/);
  assert.deepEqual(rows(app, "account", "providerId"), [], "ログイン方法を足さない");
  assert.equal(app.mails().length, sent, "ログイン方法の追加を知らせない");
  assert.deepEqual(rows(app, "session", "userId"), []);
});

test("ログインの途中で利用を停止されても、ログインの状態を残さない", async (t) => {
  const app = startAt(t);
  addMember(app, "1", TARO);
  const tab = app.browser();
  await tab.post("/login/email", { email: TARO });
  // 停止の判定を読んだ後、ログインの状態を書く直前に、管理者が停止する
  app.hook.before = (sql) => {
    if (/^insert into "session"/i.test(sql)) app.db.prepare('UPDATE "user" SET "banned" = 1 WHERE "id" = ?').run("1");
  };
  t.mock.method(console, "error", () => {});
  await tab.post("/login/email/verify", { otp: lastCode(app) });
  app.hook.before = () => {};
  assert.deepEqual(rows(app, "session", "userId"), [], "停止した会員のログインの状態を残さない");
  assert.equal((await tab.get("/api/me")).status, 401);
});

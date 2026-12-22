// ログイン画面・メールアドレスでのログイン・ログアウト（src/features/login）と、本人確認（src/features/reauth）
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { startApp } from "./app.ts";
import {
  addAccount,
  addMember,
  addOther,
  addPasskey,
  answerAs,
  comeBack,
  lastCode,
  MINUTE,
  rows,
  screen,
  signedIn,
  signIn,
  startAt,
  TARO,
  wrongCode,
} from "./flows.ts";
import { T0 } from "./helpers.ts";

const BAD_EMAIL = "メールアドレスは、taro@example.com のような形で入力してください。";
const WRONG = "コードが違います。もう一度入力してください。";
const RECENT =
  "少し前に送ったコードがまだ使えます。届いていなければ、再送ボタンが押せるようになってからお試しください。";

test("ログイン画面: 設定したログイン方法だけを出す。ログイン中ならマイページへ", async (t) => {
  const res = await startApp(t, {
    config: { termsUrl: "https://example.jp/terms", privacyUrl: "https://example.jp/privacy" },
  })
    .browser()
    .get("/");
  assert.equal(screen(res).title, "ログイン・会員登録");
  assert.deepEqual(screen(res).actions, ["/login/line LINEでログイン", "/login/google Googleでログイン"]);
  assert.deepEqual(screen(res).links, ["/login/email メールアドレスでログイン"]);
  assert.match(
    res.text,
    /href="https:\/\/example\.jp\/terms">利用規約.*href="https:\/\/example\.jp\/privacy">プライバシー/,
  );
  assert.deepEqual(screen(res).notices, []);

  const off = await startApp(t, { config: { providers: { line: false, google: true }, mail: { transport: "off" } } })
    .browser()
    .get("/");
  assert.deepEqual([screen(off).actions, screen(off).links], [["/login/google Googleでログイン"], []]);
  assert.doesNotMatch(off.text, /利用規約|プライバシー/);

  const { tab } = await signedIn(t);
  assert.equal((await tab.get("/")).location, "/mypage");
  assert.equal((await tab.get("/?error=unknown")).location, "/mypage");
});

test("ログイン画面の知らせ: 退会・登録の取り消しのあと", async (t) => {
  const tab = startApp(t).browser();
  const shown = async (code: string) => screen(await tab.get(`/?done=${code}`)).notices;
  assert.deepEqual(await shown("deleted"), ["info: 退会しました。ご利用ありがとうございました。"]);
  assert.deepEqual(await shown("signup_cancelled"), ["info: 会員登録をやめました。入力した内容は保存していません。"]);
  assert.deepEqual(await shown("constructor"), []);
  assert.equal((await tab.get("/?error=SIGNUP_REQUIRED")).location, "/signup");
});

test("ログイン中に、登録の操作を断られたとき: 処理が進んでいるか、完了しているかを伝える", async (t) => {
  // 登録の期限は DB の時計でも比べるので、登録するところは今の時刻で動かす
  const realNow = Date.now();
  const { tab } = await signedIn(t);
  const res = await tab.get("/?error=signup_busy");
  assert.deepEqual(
    [screen(res).title, screen(res).heading, screen(res).links],
    ["会員登録", "会員登録の処理が進んでいます", ["/mypage マイページへ"]],
  );
  assert.match(res.text, /<p>処理がすでに進んでいたため、受け付けられませんでした。<\/p>/);

  t.mock.timers.setTime(realNow);
  const app = startApp(t);
  const done = app.browser();
  await signIn(app, done, "hanako@example.jp");
  await done.post("/signup", {
    familyName: "佐藤",
    givenName: "花子",
    familyNameKana: "サトウ",
    givenNameKana: "ハナコ",
    phone: "07020000001",
  });
  const finished = await done.get("/?error=signup_busy");
  assert.equal(screen(finished).heading, "会員登録は完了しています");
  assert.match(finished.text, /<p>登録が先に済んだため、受け付けられませんでした。<\/p>/);
});

test("LINE・Google でのログイン: 止めている方法は始められず、始められなければ知らせる", async (t) => {
  const app = startApp(t, { config: { providers: { line: false, google: true } }, secrets: { google: undefined } });
  const tab = app.browser();
  assert.equal((await tab.post("/login/line")).location, "/");
  assert.equal((await tab.post("/login/google")).location, "/?error=unknown");
});

test("LINE・Google でのログイン: 相手の画面でやめれば、ログイン画面へ戻って知らせる", async (t) => {
  const tab = startApp(t).browser();
  const start = await tab.post("/login/line");
  const state = new URL(start.location ?? assert.fail("LINE の画面へ送られない")).searchParams.get("state");
  const back = await tab.get(`/api/auth/callback/line?error=access_denied&state=${state}`);
  assert.match(back.location ?? "", /^\/\?error=access_denied/);
});

test("ログアウトすると、ログイン状態と Cookie が消える", async (t) => {
  const { app, tab } = await signedIn(t);
  assert.equal((await tab.post("/logout")).location, "/");
  assert.deepEqual(rows(app, "session", "id"), []);
  assert.equal(tab.cookies.has("better-auth.session_token"), false);
});

test("メールアドレスでのログイン: 入力の画面。送れない設定ならログイン画面へ、ログイン中ならマイページへ", async (t) => {
  const tab = startApp(t).browser();
  const page = screen(await tab.get("/login/email"));
  assert.deepEqual(
    [page.status, page.title, page.actions, page.values],
    [200, "メールアドレスでログイン", ["/login/email コードを送る"], { email: "" }],
  );
  const off = startApp(t, { config: { mail: { transport: "off" } } }).browser();
  assert.equal((await off.get("/login/email")).location, "/");
  assert.equal((await off.post("/login/email", { email: TARO })).location, "/");
  assert.equal((await (await signedIn(t)).tab.get("/login/email")).location, "/mypage");
});

test("メールアドレスでのログイン: 形の誤りは欄に出し、送らない", async (t) => {
  const app = startApp(t);
  const res = await app.browser().post("/login/email", { email: "taro@" });
  const page = screen(res);
  assert.deepEqual([page.status, page.title, page.errors], [400, "メールアドレスでログイン", { email: BAD_EMAIL }]);
  assert.deepEqual(page.values, { email: "taro@" });
  assert.match(res.text, /src="\/assets\/form\.js"/);
  assert.deepEqual(app.mails(), []);
});

test("メールアドレスでのログイン: Turnstile を通らなければ送らない。誤りの画面にも Turnstile を出す", async (t) => {
  const app = startApp(t, {
    config: { turnstileSiteKey: "site-key" },
    secrets: { turnstileSecretKey: "turnstile-secret" },
  });
  const sent: unknown[] = [];
  t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    const body = init.body;
    const token = body instanceof FormData || body instanceof URLSearchParams ? body.get("response") : body;
    sent.push(token);
    return Response.json({ success: token === "good" });
  });
  const tab = app.browser();
  const bad = await tab.post("/login/email", { email: TARO, "cf-turnstile-response": "bad" });
  const page = screen(bad);
  assert.deepEqual(
    [page.status, page.pageErrors, page.values],
    [400, ["確認が完了しませんでした。もう一度お試しください。"], { email: TARO }],
  );
  assert.match(bad.text, /data-sitekey="site-key"/);
  assert.match(bad.text, /challenges\.cloudflare\.com\/turnstile/);
  assert.deepEqual(app.mails(), []);
  assert.equal(
    (await tab.post("/login/email", { email: TARO, "cf-turnstile-response": "good" })).location,
    "/login/email/code",
  );
  assert.deepEqual(sent, ["bad", "good"]);
  assert.match((await tab.get("/login/email")).text, /data-sitekey="site-key"/);
});

test("メールアドレスでのログイン: コードを送れなければ、入力したアドレスを確かめてもらう", async (t) => {
  t.mock.method(console, "error", () => {});
  const app = startApp(t, { config: { mail: { transport: "mailpit", url: "http://localhost:8025", from: "a@b.jp" } } });
  t.mock.method(globalThis, "fetch", async () => new Response("", { status: 500 }));
  const page = screen(await app.browser().post("/login/email", { email: TARO }));
  assert.deepEqual(
    [page.status, page.errors, page.values],
    [400, { email: "コードを送れませんでした。メールアドレスを確かめて、もう一度お試しください。" }, { email: TARO }],
  );
});

test("認証コードの画面: 送り先を伏せ字で出し、再送は 30 秒待つ。早ければ前のコードを使ってもらう", async (t) => {
  const app = startAt(t);
  const tab = app.browser();
  for (const path of ["/login/email/code"]) assert.equal((await tab.get(path)).location, "/login/email");
  for (const path of ["/login/email/resend", "/login/email/verify"]) {
    assert.equal((await tab.post(path)).location, "/login/email", path);
  }
  await tab.post("/login/email", { email: TARO });
  const res = await tab.get("/login/email/code");
  const page = screen(res);
  assert.deepEqual(
    [page.status, page.title, page.heading, page.wait],
    [200, "認証コードの入力", "認証コードの入力", 30],
  );
  assert.deepEqual(page.actions, ["/login/email/verify 確認する", "/login/email/resend コードを再送する"]);
  assert.match(res.text, /<p>t[^<]*@example\.jp に6桁のコード/);
  assert.doesNotMatch(res.text, /taro@/);
  assert.match(res.text, /<a href="\/login\/email">戻る/);
  assert.match(res.text, /src="\/assets\/resend\.js"/);

  const early = screen(await tab.post("/login/email/resend"));
  assert.deepEqual([early.status, early.notices, app.mails().length], [200, [`info: ${RECENT}`], 1]);
  t.mock.timers.setTime(T0 + 31_000);
  const again = screen(await tab.post("/login/email/resend"));
  assert.deepEqual(
    [again.status, again.notices, again.wait, app.mails().length],
    [200, ["info: コードを再送しました。"], 60, 2],
  );
});

test("認証コードの誤り: 形の誤りと違うコードは欄に出し、正しいコードでログインする", async (t) => {
  const app = startAt(t);
  addMember(app);
  const tab = app.browser();
  await tab.post("/login/email", { email: TARO });
  const short = screen(await tab.post("/login/email/verify", { otp: "12a" }));
  assert.equal(short.status, 400);
  assert.match(short.errors["otp"] ?? "", /6桁/);
  assert.equal(short.values["otp"], "12a");
  const wrong = screen(await tab.post("/login/email/verify", { otp: wrongCode(app) }));
  assert.deepEqual([wrong.status, wrong.errors, wrong.values], [400, { otp: WRONG }, { otp: wrongCode(app) }]);
  assert.equal((await tab.post("/login/email/verify", { otp: lastCode(app) })).location, "/mypage");
  assert.equal(tab.cookies.has("otp_email"), false);
  assert.equal(tab.cookies.has("better-auth.session_token"), true);
});

test("認証コードの送信の上限: 同じ送り先は 1 時間に 5 回まで。超えたら、再開の時刻を伝える", async (t) => {
  const app = startAt(t);
  const tab = app.browser();
  await tab.post("/login/email", { email: TARO });
  for (let i = 1; i < 5; i++) {
    t.mock.timers.setTime(T0 + i * 3 * MINUTE);
    await tab.post("/login/email/resend");
  }
  assert.equal(app.mails().length, 5);
  t.mock.timers.setTime(T0 + 20 * MINUTE);
  const resend = screen(await tab.post("/login/email/resend"));
  assert.equal(resend.status, 400);
  assert.match(resend.pageErrors.join(), /^送信回数の上限に達しました。.*以降にお試しください。$/);
  const entry = screen(await tab.post("/login/email", { email: TARO }));
  assert.equal(entry.status, 400);
  assert.match(entry.errors["email"] ?? "", /^送信回数の上限に達しました。/);
  assert.equal(app.mails().length, 5);
});

test("会員のいないアドレスのコードが合えば、会員を作らずに新規登録へ進む", async (t) => {
  const app = startAt(t);
  const tab = app.browser();
  assert.equal((await signIn(app, tab, "new@example.jp")).location, "/signup");
  assert.deepEqual(rows(app, "user", "id"), []);
  assert.deepEqual([tab.cookies.has("otp_email"), tab.cookies.has("signup")], [false, true]);
});

// ---------- 本人確認 ----------

const EDIT = "/mypage?edit=customer#customer";

/** 10 分を過ぎてからお客様情報の編集を開き、本人確認の画面へ回ったところ */
async function asked(t: TestContext, ...args: [Parameters<typeof signedIn>[1]?, Parameters<typeof signedIn>[2]?]) {
  const s = await signedIn(t, ...args);
  t.mock.timers.setTime(T0 + 10 * MINUTE);
  assert.equal((await s.tab.get(EDIT)).location, "/reauth");
  return s;
}

test("本人確認: その会員に登録済みで、使える方法だけを出す", async (t) => {
  const { app, tab } = await asked(t);
  const actions = async () => screen(await tab.get("/reauth")).actions;
  const mail = `/reauth/email メール（${TARO}）にコードを送る`;
  assert.deepEqual(await actions(), [mail]);
  assert.doesNotMatch((await tab.get("/reauth")).text, /顔・指紋で確認/);
  addAccount(app, "line");
  addAccount(app, "google");
  addPasskey(app, "p1");
  assert.deepEqual(await actions(), ["/reauth/line LINEで確認", "/reauth/google Googleで確認", mail]);
  const res = await tab.get("/reauth");
  assert.match(res.text, /顔・指紋で確認/);
  assert.match(res.text, /src="\/assets\/passkey\.js"/);
  assert.equal(screen(res).title, "本人確認");
  app.bindings.config.providers = { line: false, google: false };
  assert.deepEqual(await actions(), [mail]);
  app.db.prepare('UPDATE "user" SET "emailVerified" = 0').run();
  assert.deepEqual(await actions(), []);
  for (const path of ["/reauth/email", "/reauth/email/verify", "/reauth/line"]) {
    assert.equal((await tab.post(path)).location, "/reauth", path);
  }
});

test("本人確認: ログインしていないか、続きの操作が無ければ始めない。やめれば続きの操作を忘れる", async (t) => {
  const { app, tab } = await asked(t);
  const guest = app.browser();
  guest.cookies.set("reauth_intent", tab.cookies.get("reauth_intent") ?? "");
  assert.deepEqual([(await guest.get("/reauth")).location, (await guest.get("/reauth/done")).location], ["/", "/"]);
  for (const path of ["/reauth/email", "/reauth/email/verify", "/reauth/line"]) {
    assert.equal((await guest.post(path)).location, "/mypage", path);
  }
  assert.equal((await tab.get("/reauth/cancel")).location, "/mypage");
  assert.equal(tab.cookies.has("reauth_intent"), false);
  for (const path of ["/reauth", "/reauth/done"]) assert.equal((await tab.get(path)).location, "/mypage", path);
  for (const path of ["/reauth/email", "/reauth/email/verify", "/reauth/line"]) {
    assert.equal((await tab.post(path)).location, "/mypage", path);
  }
  assert.deepEqual(app.mails(), []);
});

test("本人確認の誤りの文", async (t) => {
  const { tab } = await asked(t);
  const unknown = "登録されていないアカウントです。この会員に登録済みの方法を選んでください。";
  for (const [code, text] of [
    ["access_denied", "本人確認がキャンセルされました。"],
    ["signup_disabled", unknown],
    ["signup%20disabled", unknown],
    ["stale", "本人確認が完了していません。もう一度お試しください。"],
    ["constructor", "本人確認ができませんでした。もう一度お試しください。"],
  ]) {
    assert.deepEqual(screen(await tab.get(`/reauth?error=${code}`)).notices, [`error: ${text}`], code);
  }
  assert.deepEqual(screen(await tab.get("/reauth")).notices, []);
});

test("メールのコードでの本人確認: 誤りは欄に出し、済んだら前のログイン状態を消して元の操作へ戻す", async (t) => {
  const { app, tab } = await asked(t);
  const res = await tab.post("/reauth/email");
  const page = screen(res);
  assert.deepEqual(
    [page.status, page.title, page.heading, page.notices, page.wait],
    [200, "本人確認", "本人確認コードの入力", ["info: コードを送りました。"], 30],
  );
  assert.deepEqual(page.actions, ["/reauth/email/verify 確認する", "/reauth/email コードを再送する"]);
  assert.match(res.text, /<p>t[^<]*@example\.jp に6桁のコード/);
  assert.match(res.text, /<a href="\/reauth">戻る/);
  assert.match(res.text, /src="\/assets\/resend\.js"/);
  assert.match(res.text, /src="\/assets\/form\.js"/);
  assert.deepEqual(screen(await tab.post("/reauth/email")).notices, [`info: ${RECENT}`]);
  const short = screen(await tab.post("/reauth/email/verify", { otp: "1" }));
  assert.equal(short.status, 400);
  assert.match(short.errors["otp"] ?? "", /6桁/);
  assert.equal(short.values["otp"], "1");
  const wrong = screen(await tab.post("/reauth/email/verify", { otp: wrongCode(app) }));
  assert.deepEqual([wrong.status, wrong.errors, wrong.values], [400, { otp: WRONG }, { otp: wrongCode(app) }]);
  const before = rows(app, "session", "id").flat();
  assert.equal((await tab.post("/reauth/email/verify", { otp: lastCode(app) })).location, "/reauth/done");
  assert.equal(rows(app, "session", "id").length, 2);
  assert.equal((await tab.get("/reauth/done")).location, EDIT);
  const after = rows(app, "session", "id").flat();
  assert.equal(after.length, 1);
  assert.notDeepEqual(after, before);
  assert.equal(tab.cookies.has("reauth_intent"), false);
});

test("本人確認のメールを送れなければ、時間をおいてもらう", async (t) => {
  t.mock.method(console, "error", () => {});
  const { tab } = await asked(
    t,
    {},
    { config: { mail: { transport: "mailpit", url: "http://localhost:8025", from: "a@b.jp" } } },
  );
  t.mock.method(globalThis, "fetch", async () => new Response("", { status: 500 }));
  const page = screen(await tab.post("/reauth/email"));
  assert.deepEqual(
    [page.status, page.pageErrors, page.notices],
    [400, ["コードを送れませんでした。時間をおいて、もう一度お試しください。"], []],
  );
});

test("LINE・Google での本人確認: 登録済みのアカウントで済ませる。LINE は自動ログインを止める", async (t) => {
  for (const provider of ["line", "google"] as const) {
    t.mock.timers.reset();
    const { app, tab } = await asked(t);
    addAccount(app, provider);
    assert.equal((await tab.post(`/reauth/${provider === "line" ? "google" : "line"}`)).location, "/reauth");
    const start = await tab.post(`/reauth/${provider}`);
    const url = new URL(start.location ?? "");
    assert.equal(url.searchParams.get("disable_auto_login"), provider === "line" ? "true" : null);
    answerAs(t, { sub: `${provider}-1`, name: "x", email: TARO, email_verified: true });
    assert.equal((await comeBack(tab, provider, start.location)).location, "/reauth/done");
    assert.equal((await tab.get("/reauth/done")).location, EDIT);
    assert.equal(rows(app, "session", "id").length, 1);
  }
});

test("LINE・Google での本人確認: 登録されていないアカウントでは会員を作らず、始められなければ知らせる", async (t) => {
  t.mock.method(console, "error", () => {});
  const { app, tab } = await asked(t);
  addAccount(app, "line");
  const start = await tab.post("/reauth/line");
  answerAs(t, { sub: "other", name: "x" });
  const back = await comeBack(tab, "line", start.location);
  assert.match(back.location ?? "", /^\/reauth\?error=signup_disabled/);
  assert.deepEqual([rows(app, "user", "id").length, tab.cookies.has("signup")], [1, false]);
  app.bindings.secrets.line = undefined;
  assert.equal((await tab.post("/reauth/line")).location, "/reauth?error=unknown");
});

test("本人確認が済んでいないうちは、元の操作へ戻さない。別の会員になっていれば、操作を中止する", async (t) => {
  const { app, tab } = await asked(t);
  assert.equal((await tab.get("/reauth/done")).location, "/reauth?error=stale");
  assert.equal(tab.cookies.has("reauth_intent"), true);
  addOther(app);
  await signIn(app, tab, "jiro@example.jp");
  const res = await tab.get("/reauth/done");
  const page = screen(res);
  assert.deepEqual(
    [page.title, page.heading, page.links],
    ["操作を中止しました", "操作を中止しました", ["/mypage マイページへ"]],
  );
  assert.match(res.text, /<p>別の会員情報でログインしたため、操作を中止しました。<\/p>/);
  assert.equal(tab.cookies.has("reauth_intent"), false);
});

test("本人確認が要る操作を、10 分以内にもう一度確かめたときは、今のログイン状態を消さない", async (t) => {
  const { app, tab } = await asked(t);
  const intent = tab.cookies.get("reauth_intent") ?? "";
  t.mock.timers.setTime(T0 + 10 * MINUTE - 1);
  tab.cookies.set("reauth_intent", intent);
  assert.equal((await tab.get("/reauth/done")).location, EDIT);
  assert.equal(rows(app, "session", "id").length, 1);
});

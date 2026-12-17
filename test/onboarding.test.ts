// 足りない項目の登録（src/features/onboarding）。すでにいる会員に、足りない項目だけを入力してもらう
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { seal } from "../src/domain/seal.ts";
import { type App } from "./app.ts";
import {
  addAccount,
  addOther,
  idToken,
  lastCode,
  MINUTE,
  rows,
  screen,
  signedIn,
  type Tab,
  TARO,
  wrongCode,
} from "./flows.ts";
import { T0 } from "./helpers.ts";

const NEW = "new@example.jp";
const NONE = {
  familyName: null,
  givenName: null,
  familyNameKana: null,
  givenNameKana: null,
  email: "line-x@noemail.invalid",
  emailVerified: 0,
  phoneNumber: null,
};
const FORM = {
  familyName: " 佐藤 ",
  givenName: "花子",
  familyNameKana: "さとう",
  givenNameKana: "ハナコ",
  email: NEW,
  phone: "070-2000-0001",
};
const SHOWN = {
  familyName: "佐藤",
  givenName: "花子",
  familyNameKana: "サトウ",
  givenNameKana: "ハナコ",
  email: NEW,
  phone: "07020000001",
};
const DONE = "/mypage?done=registered";
const EMAIL_TAKEN = "このメールアドレスは、すでに別の会員情報で使われています。";
const PHONE_TAKEN =
  "この電話番号は、ほかの会員情報で登録されています。ご自身の別の会員情報で登録した場合は、そちらでログインしてください。";
const COLUMNS = ["familyName", "givenName", "familyNameKana", "givenNameKana", "email", "emailVerified", "phoneNumber"];
const member = (app: App) => rows(app, "user", ...COLUMNS)[0];
const setPending = async (app: App, tab: Tab, pending: object | string) =>
  tab.cookies.set(
    "onboard",
    await seal(
      app.bindings.secrets.authSecret,
      "onboard",
      typeof pending === "string" ? pending : JSON.stringify(pending),
    ),
  );

test("足りない項目だけを入力してもらう。済んでいればマイページへ、ログインしていなければログイン画面へ", async (t) => {
  for (const [missing, fields] of [
    [{ familyName: null }, ["familyName", "givenName"]],
    [{ givenNameKana: null }, ["familyNameKana", "givenNameKana"]],
    [{ phoneNumber: null }, ["phone"]],
    [{ emailVerified: 0 }, ["email"]],
    [NONE, Object.keys(SHOWN)],
  ] as const) {
    t.mock.timers.reset();
    const { tab } = await signedIn(t, missing);
    const res = await tab.get("/onboarding");
    const page = screen(res);
    assert.deepEqual([page.status, page.title], [200, "会員情報の登録"]);
    assert.deepEqual(Object.keys(page.values), fields);
    assert.equal(
      res.text.includes(`メールアドレス<span class="tag">確認済み</span></dt><dd>${TARO}</dd>`),
      !fields.some((f) => f === "email"),
    );
    assert.equal(res.text.includes("電話番号：09011112222"), !fields.some((f) => f === "phone"));
    assert.match(res.text, /src="\/assets\/form\.js"/);
    assert.doesNotMatch(res.text, /Google に登録されたお名前/);
  }
  t.mock.timers.reset();
  const { app, tab } = await signedIn(t);
  assert.equal((await tab.get("/onboarding")).location, "/mypage");
  assert.equal((await app.browser().get("/onboarding")).location, "/");
  assert.equal((await app.browser().get("/onboarding/verify")).location, "/");
});

test("Google のお名前を下書きとして入れる。読めなければ入れない。入力した後は上書きしない", async (t) => {
  const { app, tab } = await signedIn(t, { familyName: null });
  addAccount(app, "google");
  const open = async (token: string | null) => {
    app.db.prepare('UPDATE "account" SET "idToken" = ?').run(token);
    const res = await tab.get("/onboarding");
    const { familyName, givenName } = screen(res).values;
    return [familyName, givenName, res.text.includes("Google に登録されたお名前を入れています")];
  };
  // base64url の - と _ を両方含む中身
  const profile = { family_name: "佐藤", given_name: "花子", x: "~~~???~~~???" };
  assert.match(idToken(profile).split(".")[1] ?? "", /-.*_.*-.*_/);
  assert.deepEqual(await open(idToken(profile)), ["佐藤", "花子", true]);
  for (const token of [
    null,
    "x",
    "x.!.x",
    "x.e30",
    idToken({ family_name: "佐藤" }),
    idToken({ given_name: "花子" }),
    idToken({ family_name: 1, given_name: "花子" }),
  ]) {
    assert.deepEqual(await open(token), ["", "", false], String(token));
  }
  app.db.prepare('UPDATE "account" SET "idToken" = ?').run(idToken(profile));
  for (const [form, names] of [
    [{ familyName: "山田" }, ["山田", ""]],
    [{ givenName: "太郎" }, ["", "太郎"]],
  ] as const) {
    const res = await tab.post("/onboarding", form);
    const page = screen(res);
    assert.deepEqual([page.status, page.values["familyName"], page.values["givenName"]], [400, ...names]);
    assert.doesNotMatch(res.text, /Google に登録されたお名前/);
  }
});

test("お名前がある会員には、Google のお名前を入れない", async (t) => {
  const { app, tab } = await signedIn(t, { phoneNumber: null });
  addAccount(app, "google", "u1", idToken({ family_name: "佐藤", given_name: "花子" }));
  assert.doesNotMatch((await tab.get("/onboarding")).text, /佐藤|Google に登録された/);
});

test("すべて足りない会員: 入力とコードの確かめで、すべてがそろう。電話番号は、コードを確かめてから登録する", async (t) => {
  const { app, tab } = await signedIn(t, NONE);
  assert.equal((await tab.post("/onboarding", FORM)).location, "/onboarding/verify");
  assert.deepEqual(member(app), ["佐藤", "花子", "サトウ", "ハナコ", NONE.email, 0, null]);
  assert.equal(app.mails().at(-1)?.to, NEW);
  const res = await tab.get("/onboarding/verify");
  const page = screen(res);
  assert.deepEqual([page.status, page.title, page.wait], [200, "確認コードの入力", 30]);
  assert.match(res.text, /<p>n[^<]*@example\.jp に6桁のコード/);
  assert.doesNotMatch(res.text, /new@example/);
  assert.match(res.text, /src="\/assets\/resend\.js"/);
  assert.match(res.text, /src="\/assets\/form\.js"/);

  // 「入力した内容を直す」で戻ると、入力した値が入っている
  const back = screen(await tab.get("/onboarding")).values;
  assert.deepEqual([back["email"], back["phone"]], [NEW, "07020000001"]);

  const verified = await tab.post("/onboarding/verify", { emailOtp: lastCode(app) });
  assert.equal(verified.location, DONE);
  assert.ok(
    verified.headers.getSetCookie().some((c) => c.startsWith("better-auth.session_token=")),
    "Better Auth が更新したログインの Cookie を、そのままブラウザへ渡す",
  );
  assert.deepEqual(member(app), ["佐藤", "花子", "サトウ", "ハナコ", NEW, 1, "07020000001"]);
  assert.equal(tab.cookies.has("onboard"), false);
  assert.equal((await tab.get("/mypage")).status, 200, "ログインしたまま");
});

test("メールアドレスがある会員: 確認コードなしで、その場で登録する。足りている項目は、送られてきても変えない", async (t) => {
  const { app, tab } = await signedIn(t, { phoneNumber: null });
  const error = await tab.post("/onboarding", { ...FORM, phone: "" });
  assert.equal(error.status, 400);
  assert.ok(error.text.includes(`確認済み</span></dt><dd>${TARO}</dd>`));
  assert.doesNotMatch(error.text, /name="email"/);
  assert.equal((await tab.post("/onboarding", FORM)).location, DONE);
  assert.deepEqual(member(app), ["山田", "太郎", "ヤマダ", "タロウ", TARO, 1, "07020000001"]);
  assert.equal(tab.cookies.has("onboard"), false);

  t.mock.timers.reset();
  const other = await signedIn(t, { familyName: null, givenNameKana: null });
  assert.equal((await other.tab.post("/onboarding", FORM)).location, DONE);
  assert.deepEqual(member(other.app), ["佐藤", "花子", "サトウ", "ハナコ", TARO, 1, "09011112222"]);
});

test("オンボーディング完了後に再送信しても、登録完了通知を重ねて送らない", async (t) => {
  const { app, tab } = await signedIn(t, { phoneNumber: null });
  const notifications = () => app.mails().filter((mail) => mail.subject === "【テスト会員】会員登録が完了しました");

  assert.equal((await tab.post("/onboarding", FORM)).location, DONE);
  await app.settle();
  assert.equal(notifications().length, 1);

  assert.equal((await tab.post("/onboarding", FORM)).location, "/mypage");
  await app.settle();
  assert.equal(notifications().length, 1);
});

test("入力の誤りは、まとめて 1 回で知らせ、整えた値を戻す。何も保存しない", async (t) => {
  const { app, tab } = await signedIn(t, NONE);
  addOther(app);
  const empty = screen(await tab.post("/onboarding"));
  assert.equal(empty.status, 400);
  assert.deepEqual(Object.keys(empty.errors), Object.keys(SHOWN));
  assert.equal(rows(app, "throttle", "key").length, 0, "形が違えば、ほかの会員のものかは確かめない");

  const taken = screen(await tab.post("/onboarding", { ...FORM, email: "jiro@example.jp", phone: "090-3333-4444" }));
  assert.deepEqual([taken.status, taken.errors], [400, { email: EMAIL_TAKEN, phone: PHONE_TAKEN }]);
  assert.deepEqual(taken.values, { ...SHOWN, email: "jiro@example.jp", phone: "09033334444" });
  assert.equal(rows(app, "throttle", "key").length, 1, "合わせて 1 回と数える");

  // 片方の形が違っても、もう片方は確かめる
  assert.deepEqual(screen(await tab.post("/onboarding", { ...FORM, email: "x", phone: "09033334444" })).errors, {
    email: "メールアドレスは、taro@example.com のような形で入力してください。",
    phone: PHONE_TAKEN,
  });
  const badPhone = screen(await tab.post("/onboarding", { ...FORM, email: "jiro@example.jp", phone: "1" })).errors;
  assert.equal(badPhone["email"], EMAIL_TAKEN);
  assert.notEqual(badPhone["phone"], PHONE_TAKEN);
  assert.deepEqual(member(app), [null, null, null, null, NONE.email, 0, null]);
  assert.deepEqual(app.mails(), []);
});

test("ほかの会員のものかを確かめられる回数を超えたら、確かめる欄に知らせる", async (t) => {
  const { app, tab } = await signedIn(t, NONE);
  for (let i = 0; i < 30; i++) await tab.post("/onboarding", { ...FORM, familyName: "" });
  const limited = /^確認の回数の上限に達しました。/;
  const both = screen(await tab.post("/onboarding", FORM)).errors;
  assert.match(both["email"] ?? "", limited);
  assert.equal(both["phone"], undefined);
  const phone = screen(await tab.post("/onboarding", { ...FORM, email: "x" })).errors;
  assert.match(phone["phone"] ?? "", limited);
  assert.deepEqual(app.mails(), []);
});

test("同じ送り先なら、送ってから 4 分以内は前のコードを使う。送り先を変えるか、4 分を過ぎたら送り直す", async (t) => {
  const { app, tab } = await signedIn(t, NONE);
  const send = async (email = NEW) => {
    assert.equal((await tab.post("/onboarding", { ...FORM, email })).location, "/onboarding/verify");
    return app.mails().length;
  };
  assert.equal(await send(), 1);
  t.mock.timers.setTime(T0 + 3 * MINUTE);
  assert.equal(await send(), 1);
  t.mock.timers.setTime(T0 + 5 * MINUTE);
  assert.equal(await send(), 2, "前に送った時刻から数える");
  assert.equal(await send("other@example.jp"), 3);
});

test("コードの再送: 送った時刻を覚えておき、入力を直したときに使う", async (t) => {
  const { app, tab } = await signedIn(t, NONE);
  await tab.post("/onboarding", FORM);
  const early = screen(await tab.post("/onboarding/resend"));
  assert.deepEqual([early.status, early.notices.length, app.mails().length], [200, 1, 1]);
  assert.match(early.notices[0] ?? "", /^info: 少し前に送ったコード/);
  t.mock.timers.setTime(T0 + 3 * MINUTE);
  assert.deepEqual(screen(await tab.post("/onboarding/resend")).notices, ["info: コードを再送しました。"]);
  t.mock.timers.setTime(T0 + 5 * MINUTE);
  await tab.post("/onboarding", FORM);
  assert.equal(app.mails().length, 2, "再送したコードを使い続ける");
  for (const min of [6, 8, 9.9]) {
    t.mock.timers.setTime(T0 + min * MINUTE);
    await tab.post("/onboarding/resend");
  }
  const limited = screen(await tab.post("/onboarding/resend"));
  assert.ok(limited.status === 400 || limited.notices.length === 1);
});

test("コードの再送を送れなかったときは、送った時刻に数えない（入力を直したとき、届いていないコードを使わせない）", async (t) => {
  t.mock.method(console, "error", () => {});
  const { app, tab } = await signedIn(t, NONE);
  await tab.post("/onboarding", FORM);
  t.mock.timers.setTime(T0 + 3 * MINUTE);
  app.bindings.config.mail = { transport: "mailpit", url: "http://localhost:8025", from: "a@b.jp" };
  t.mock.method(globalThis, "fetch", async () => new Response("", { status: 500 }));
  assert.equal(screen(await tab.post("/onboarding/resend")).status, 400);
  app.bindings.config.mail = { transport: "console" };
  t.mock.timers.setTime(T0 + 5 * MINUTE);
  assert.equal((await tab.post("/onboarding", FORM)).location, "/onboarding/verify");
  assert.deepEqual(
    app.mails().map((m) => m.to),
    [NEW, NEW],
  );
});

test("コードを送れなければ、入力の画面と再送の画面で知らせる", async (t) => {
  t.mock.method(console, "error", () => {});
  const { app, tab } = await signedIn(t, NONE);
  app.bindings.config.mail = { transport: "mailpit", url: "http://localhost:8025", from: "a@b.jp" };
  t.mock.method(globalThis, "fetch", async () => new Response("", { status: 500 }));
  const entry = screen(await tab.post("/onboarding", FORM));
  assert.deepEqual(
    [entry.status, entry.errors, entry.values["email"], entry.values["phone"]],
    [
      400,
      { email: "コードを送れませんでした。メールアドレスを確かめて、もう一度お試しください。" },
      NEW,
      "07020000001",
    ],
  );
  await setPending(app, tab, { uid: "u1", email: "x@example.jp", emailAt: T0 });
  const resend = screen(await tab.post("/onboarding/resend"));
  assert.deepEqual(
    [resend.status, resend.pageErrors],
    [400, ["コードを送れませんでした。時間をおいて、もう一度お試しください。"]],
  );
});

test("コードの誤りは欄に出し、正しいコードを入れるまで登録しない", async (t) => {
  const { app, tab } = await signedIn(t, NONE);
  await tab.post("/onboarding", FORM);
  const empty = screen(await tab.post("/onboarding/verify", { emailOtp: "" }));
  assert.deepEqual([empty.status, empty.errors], [400, { emailOtp: "メールのコードを入力してください。" }]);
  const short = screen(await tab.post("/onboarding/verify", { emailOtp: "1 2" }));
  assert.deepEqual([short.status, short.values], [400, { emailOtp: "12" }]);
  assert.match(short.errors["emailOtp"] ?? "", /6桁/);
  const wrong = screen(await tab.post("/onboarding/verify", { emailOtp: wrongCode(app) }));
  assert.deepEqual(
    [wrong.status, wrong.errors, wrong.values],
    [400, { emailOtp: "コードが違います。もう一度入力してください。" }, { emailOtp: wrongCode(app) }],
  );
  const otp = lastCode(app);
  addOther(app, { email: NEW });
  const taken = screen(await tab.post("/onboarding/verify", { emailOtp: otp }));
  assert.deepEqual([taken.status, taken.errors], [400, { emailOtp: EMAIL_TAKEN }]);
  assert.deepEqual(member(app)?.slice(4), [NONE.email, 0, null]);
});

test("入力のあとに、ほかの会員が同じ番号を登録したとき: コードを使う前に知らせる", async (t) => {
  const { app, tab } = await signedIn(t, NONE);
  await tab.post("/onboarding", FORM);
  addOther(app, { phoneNumber: "07020000001" });
  const page = screen(await tab.post("/onboarding/verify", { emailOtp: lastCode(app) }));
  assert.deepEqual([page.status, page.pageErrors], [400, [PHONE_TAKEN]]);
  assert.deepEqual(member(app)?.slice(4), [NONE.email, 0, null]);
});

/** 電話番号を登録する問い合わせの直前に、ほかの会員が同じ番号を登録する */
const takePhoneLast = (app: App) => {
  app.hook.before = (sql) => {
    if (!/^UPDATE.* "phoneNumber"/i.test(sql)) return;
    app.hook.before = () => {};
    addOther(app, { phoneNumber: "07020000001" });
  };
};

test("確かめたあとに、ほかの会員が同じ番号を登録したとき: 別の番号を入力してもらう", async (t) => {
  const { app, tab } = await signedIn(t, NONE);
  await tab.post("/onboarding", FORM);
  takePhoneLast(app);
  assert.equal((await tab.post("/onboarding/verify", { emailOtp: lastCode(app) })).location, "/onboarding");
  assert.deepEqual(member(app)?.slice(4), [NEW, 1, null]);
  assert.deepEqual(Object.keys(screen(await tab.get("/onboarding")).values), ["phone"]);

  t.mock.timers.reset();
  const other = await signedIn(t, { phoneNumber: null });
  takePhoneLast(other.app);
  const page = screen(await other.tab.post("/onboarding", FORM));
  assert.deepEqual([page.status, page.errors, page.values], [400, { phone: PHONE_TAKEN }, { phone: "07020000001" }]);
});

test("電話番号がある会員: コードを確かめても、番号は変えない", async (t) => {
  const { app, tab } = await signedIn(t, { email: NONE.email, emailVerified: 0 });
  await tab.post("/onboarding", FORM);
  // 入力で電話番号を求めていなければ、確認待ちの内容に番号を入れない
  await setPending(app, tab, { uid: "u1", email: NEW, emailAt: T0, phone: "07020000001" });
  assert.equal((await tab.post("/onboarding/verify", { emailOtp: lastCode(app) })).location, DONE);
  assert.deepEqual(member(app)?.slice(4), [NEW, 1, "09011112222"]);
});

test("確認待ちの内容が無いか、壊れているか、別の会員のものなら、入力からやり直す", async (t) => {
  const { app, tab } = await signedIn(t, NONE);
  const opens = [
    () => tab.get("/onboarding/verify"),
    () => tab.post("/onboarding/resend"),
    () => tab.post("/onboarding/verify", { emailOtp: "123456" }),
  ];
  for (const open of opens) assert.equal((await open()).location, "/onboarding");
  for (const pending of ["{", { uid: "u2", email: NEW, emailAt: T0 }, { uid: "u1", email: NEW }]) {
    await setPending(app, tab, pending);
    for (const open of opens) assert.equal((await open()).location, "/onboarding");
  }
});

test("コードを確かめる前に、ほかの画面でメールアドレスの登録が済んでいれば、完了とする", async (t) => {
  const { app, tab } = await signedIn(t, NONE);
  await tab.post("/onboarding", FORM);
  app.db.prepare('UPDATE "user" SET "email" = ?, "emailVerified" = 1').run(NEW);
  assert.equal((await tab.post("/onboarding/verify", { emailOtp: "1" })).location, DONE);
  assert.equal(tab.cookies.has("onboard"), false);
});

async function stale(t: TestContext) {
  const s = await signedIn(t, NONE);
  await s.tab.post("/onboarding", FORM);
  t.mock.timers.setTime(T0 + 10 * MINUTE);
  return s;
}

test("10 分を過ぎた送信は、本人確認のあとに入力の画面へ戻す。開くだけなら本人確認は要らない", async (t) => {
  const { tab } = await stale(t);
  for (const path of ["/onboarding", "/onboarding/resend", "/onboarding/verify"]) {
    tab.cookies.delete("reauth_intent");
    assert.equal((await tab.post(path, FORM)).location, "/reauth", path);
    assert.match((await tab.get("/reauth")).text, /<p>「会員情報の登録」の前に/);
  }
  assert.equal((await tab.get("/onboarding")).status, 200);
  assert.equal((await tab.get("/onboarding/verify")).status, 200);
  t.mock.timers.setTime(T0);
  assert.equal((await tab.get("/reauth/done")).location, "/onboarding");
});

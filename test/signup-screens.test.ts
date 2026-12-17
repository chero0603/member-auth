// 新規登録の画面（src/features/signup）。入力の確かめ・確認コード・お知らせ・送り直し・取り消し。
// 完了と取り消しが重なったときは signup-race.test.ts、LINE・Google から始めるところは auth.test.ts
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test, type TestContext } from "node:test";
import type { SignUpData } from "../src/domain/signup.ts";
import { sha256 } from "../src/domain/hash.ts";
import { type App, startApp } from "./app.ts";
import {
  addAccount,
  addMember,
  addOther,
  lastCode,
  MINUTE,
  rows,
  screen,
  signIn,
  type Tab,
  TARO,
  wrongCode,
} from "./flows.ts";

const NEW = "new@example.jp";
const FORM = {
  familyName: " 佐藤 ",
  givenName: "花子",
  familyNameKana: "さとう",
  givenNameKana: "ハナコ",
  phone: "070-2000-0001",
};
const SHOWN = {
  username: "",
  familyName: "佐藤",
  givenName: "花子",
  familyNameKana: "サトウ",
  givenNameKana: "ハナコ",
  phone: "07020000001",
};
const DONE = "/mypage?done=registered";
const LINE: SignUpData = { account: { providerId: "line", accountId: "U-1" } };
const GOOGLE: SignUpData = {
  account: { providerId: "google", accountId: "G-1" },
  draft: { familyName: "田中", givenName: "一郎" },
};
const PHONE_TAKEN =
  "この電話番号は、ほかの会員情報で登録されています。ご自身の別の会員情報で登録した場合は、そちらでログインしてください。";
const TITLE = "会員情報の登録";

/** 時計を今の時刻で止める（登録の期限は DB の時計でも比べるため）。返すのは、ms だけ進める関数 */
function freeze(t: TestContext) {
  const now = Date.now();
  t.mock.timers.enable({ apis: ["Date"], now });
  return (ms: number) => {
    t.mock.timers.setTime(now + ms);
  };
}

/** 登録の途中の情報 data を持つブラウザ（LINE・Google などで本人を確かめたあと） */
async function signingUp(t: TestContext, data: SignUpData) {
  const tick = freeze(t);
  const app = startApp(t);
  const tab = app.browser();
  tab.cookies.set("signup", "signup-token");
  const now = new Date();
  app.db
    .prepare(
      'INSERT INTO "verification" ("id", "identifier", "value", "expiresAt", "createdAt", "updatedAt") VALUES (?, ?, ?, ?, ?, ?)',
    )
    .run(
      "v1",
      `signup:${await sha256("signup-token")}`,
      JSON.stringify(data),
      new Date(now.getTime() + 60 * MINUTE).toISOString(),
      now.toISOString(),
      now.toISOString(),
    );
  return { app, tab, tick };
}

/** 登録の途中の情報の中身 */
const draft = (app: App): unknown => {
  const row = app.db.prepare(`SELECT "value" FROM "verification" WHERE "identifier" LIKE 'signup:%'`).get();
  return row ? JSON.parse(String(row["value"])) : null;
};
const toCode = async (tab: Tab, email = NEW) =>
  assert.equal((await tab.post("/signup", { ...FORM, email })).location, "/signup/verify");

test("入力の画面: メールアドレスを確かめてあれば、それを出して入力を求めない", async (t) => {
  freeze(t);
  const app = startApp(t);
  const tab = app.browser();
  await signIn(app, tab, NEW);
  const res = await tab.get("/signup");
  const page = screen(res);
  assert.deepEqual([page.status, page.title], [200, TITLE]);
  assert.deepEqual(page.values, {
    username: "",
    familyName: "",
    givenName: "",
    familyNameKana: "",
    givenNameKana: "",
    phone: "",
  });
  assert.match(res.text, /メールアドレス<span class="tag">確認済み<\/span><\/dt><dd>new@example\.jp<\/dd>/);
  assert.match(res.text, /src="\/assets\/form\.js"/);
  assert.doesNotMatch(res.text, /Google に登録されたお名前/);
  assert.equal((await tab.post("/signup", { ...FORM, email: "ignored@example.jp" })).location, DONE);
  assert.deepEqual(
    rows(
      app,
      "user",
      "email",
      "emailVerified",
      "familyName",
      "givenName",
      "familyNameKana",
      "givenNameKana",
      "phoneNumber",
    ),
    [[NEW, 1, "佐藤", "花子", "サトウ", "ハナコ", "07020000001"]],
  );
  assert.deepEqual(rows(app, "account", "id"), []);
  await app.settle();
  const notice = app.mails().at(-1);
  assert.deepEqual([notice?.to, notice?.subject], [NEW, "【テスト会員】会員登録が完了しました"]);
  assert.doesNotMatch(notice?.text ?? "", /07020000001|https?:\/\/|mailto:/);
  assert.equal((await tab.get("/mypage")).status, 200);
});

test("入力の画面: Google のお名前を下書きとして入れ、入力を送った後は、送った値を出す", async (t) => {
  const { tab } = await signingUp(t, GOOGLE);
  const res = await tab.get("/signup");
  assert.deepEqual(screen(res).values, {
    username: "",
    familyName: "田中",
    givenName: "一郎",
    familyNameKana: "",
    givenNameKana: "",
    email: "",
    phone: "",
  });
  assert.match(res.text, /Google に登録されたお名前を入れています/);
  const bad = await tab.post("/signup", { ...FORM, phone: "" });
  assert.doesNotMatch(bad.text, /Google に登録されたお名前/, "姓を直したら、下書きとは言わない");
  const same = await tab.post("/signup", { ...FORM, familyName: "田中", phone: "" });
  assert.match(same.text, /Google に登録されたお名前/);
  await toCode(tab);
  const back = await tab.get("/signup");
  assert.deepEqual(screen(back).values, { ...SHOWN, email: NEW });
  assert.doesNotMatch(back.text, /Google に登録されたお名前/);
  assert.equal((await tab.post("/signup", { ...FORM, familyName: "田中", email: NEW })).location, "/signup/verify");
  assert.doesNotMatch((await tab.get("/signup")).text, /Google に登録されたお名前/, "入力したお名前として扱う");
});

test("入力の誤りは、まとめて 1 回で知らせ、整えた値を戻す", async (t) => {
  const { app, tab } = await signingUp(t, LINE);
  addOther(app);
  const empty = screen(await tab.post("/signup"));
  assert.deepEqual([empty.status, empty.title], [400, TITLE]);
  assert.deepEqual(Object.keys(empty.errors), [
    "familyName",
    "givenName",
    "familyNameKana",
    "givenNameKana",
    "email",
    "phone",
  ]);
  assert.equal(rows(app, "throttle", "key").length, 0, "電話番号の形が違えば、ほかの会員のものかは確かめない");
  const taken = screen(await tab.post("/signup", { ...FORM, email: "x", phone: "090-3333-4444" }));
  assert.deepEqual(taken.errors, {
    email: "メールアドレスは、taro@example.com のような形で入力してください。",
    phone: PHONE_TAKEN,
  });
  assert.deepEqual(taken.values, { ...SHOWN, email: "x", phone: "09033334444" });
  for (let i = 0; i < 29; i++) await tab.post("/signup", { ...FORM, email: "x" });
  const limited = screen(await tab.post("/signup", { ...FORM, email: NEW })).errors;
  assert.match(limited["phone"] ?? "", /^確認の回数の上限に達しました。/);
  assert.equal(limited["email"], undefined);
  assert.deepEqual([app.mails(), draft(app)], [[], LINE]);
});

test("確認コードの画面: 誤りは欄に出し、正しいコードで会員を作る", async (t) => {
  const { app, tab } = await signingUp(t, LINE);
  for (const open of [
    () => tab.get("/signup/verify"),
    () => tab.post("/signup/resend"),
    () => tab.post("/signup/verify", { otp: "123456" }),
  ]) {
    assert.equal((await open()).location, "/signup", "入力を送る前なら、入力の画面へ");
  }
  await toCode(tab);
  const res = await tab.get("/signup/verify");
  const page = screen(res);
  assert.deepEqual([page.status, page.title, page.wait], [200, "確認コードの入力", 30]);
  assert.match(res.text, /<p>n[^<]*@example\.jp に6桁のコード/);
  assert.doesNotMatch(res.text, /new@example/);
  assert.match(res.text, /src="\/assets\/resend\.js"/);
  assert.match(res.text, /src="\/assets\/form\.js"/);
  const short = screen(await tab.post("/signup/verify", { otp: "1 2" }));
  assert.deepEqual([short.status, short.values], [400, { otp: "12" }]);
  assert.match(short.errors["otp"] ?? "", /6桁/);
  const wrong = screen(await tab.post("/signup/verify", { otp: wrongCode(app) }));
  assert.deepEqual(
    [wrong.status, wrong.errors, wrong.values],
    [400, { otp: "コードが違います。もう一度入力してください。" }, { otp: wrongCode(app) }],
  );
  assert.deepEqual(rows(app, "user", "id"), []);
  assert.equal((await tab.post("/signup/verify", { otp: lastCode(app) })).location, DONE);
  assert.deepEqual(rows(app, "user", "email", "phoneNumber"), [[NEW, "07020000001"]]);
  assert.deepEqual(rows(app, "account", "providerId", "accountId"), [["line", "U-1"]]);
});

test("入力を直して送り直したとき: 同じ送り先なら 4 分以内は送り直さず、直した値で登録する", async (t) => {
  const { app, tab, tick } = await signingUp(t, LINE);
  await toCode(tab);
  tick(3 * MINUTE);
  assert.equal((await tab.post("/signup", { ...FORM, givenName: "華子", email: NEW })).location, "/signup/verify");
  assert.equal(app.mails().length, 1);
  tick(5 * MINUTE);
  await toCode(tab);
  assert.equal(app.mails().length, 2, "送った時刻は、送り直さなかったときに延ばさない");
  await toCode(tab, "other@example.jp");
  assert.equal(app.mails().length, 3);
});

test("コードの再送: 送った時刻を覚えておく。早ければ送らない", async (t) => {
  const { app, tab, tick } = await signingUp(t, LINE);
  await toCode(tab);
  const early = screen(await tab.post("/signup/resend"));
  assert.deepEqual([early.status, early.notices.length, app.mails().length], [200, 1, 1]);
  assert.match(early.notices[0] ?? "", /^info: 少し前に送ったコード/);
  const before = draft(app);
  tick(3 * MINUTE);
  const again = screen(await tab.post("/signup/resend"));
  assert.deepEqual([again.status, again.notices, app.mails().length], [200, ["info: コードを再送しました。"], 2]);
  assert.notDeepEqual(draft(app), before);
  tick(5 * MINUTE);
  await toCode(tab);
  assert.equal(app.mails().length, 2, "再送したコードを使い続ける");
  assert.equal((await tab.post("/signup/verify", { otp: lastCode(app) })).location, DONE);
});

test("コードを送れなければ、入力の画面と確認コードの画面で知らせる", async (t) => {
  t.mock.method(console, "error", () => {});
  const { app, tab, tick } = await signingUp(t, LINE);
  const mail = app.bindings.config.mail;
  const fail = () => {
    app.bindings.config.mail = { transport: "mailpit", url: "http://localhost:8025", from: "a@b.jp" };
    return t.mock.method(globalThis, "fetch", async () => new Response("", { status: 500 }));
  };
  const down = fail();
  const entry = screen(await tab.post("/signup", { ...FORM, email: "first@example.jp" }));
  assert.deepEqual(
    [entry.status, entry.errors, entry.values],
    [
      400,
      { email: "コードを送れませんでした。メールアドレスを確かめて、もう一度お試しください。" },
      { ...SHOWN, email: "first@example.jp" },
    ],
  );
  assert.deepEqual(draft(app), LINE);
  down.mock.restore();
  app.bindings.config.mail = mail;
  await toCode(tab);
  const before = draft(app);
  tick(MINUTE);
  fail();
  const resend = screen(await tab.post("/signup/resend"));
  assert.deepEqual(
    [resend.status, resend.errors],
    [400, { otp: "コードを送れませんでした。時間をおいて、もう一度お試しください。" }],
  );
  assert.deepEqual(draft(app), before);
});

test("ほかの会員のメールアドレスを入力したとき: 画面は同じで、持ち主にお知らせだけを送る。コードが合っても登録もログインもしない", async (t) => {
  for (const [data, name] of [
    [LINE, "LINE"],
    [GOOGLE, "Google"],
  ] as const) {
    t.mock.timers.reset();
    const { app, tab, tick } = await signingUp(t, data);
    addMember(app);
    await toCode(tab, TARO);
    const sent = app.mails();
    assert.deepEqual(
      sent.map((m) => [m.to, m.subject]),
      [[TARO, "【テスト会員】会員登録についてのお知らせ"]],
    );
    assert.match(sent[0]?.text ?? "", new RegExp(`マイページで ${name} を追加してください`));
    const page = screen(await tab.get("/signup/verify"));
    assert.deepEqual([page.status, page.title, page.wait], [200, "確認コードの入力", 30]);
    const shown = async (otp: string) => screen(await tab.post("/signup/verify", { otp })).errors["otp"];
    const wrong = "コードが違います。もう一度入力してください。";
    for (let i = 0; i < 3; i++) assert.equal(await shown("000000"), wrong);
    assert.equal(await shown("000000"), "3回間違えたため、このコードは使えなくなりました。コードを再送してください。");
    tick(MINUTE);
    assert.deepEqual(screen(await tab.post("/signup/resend")).notices, ["info: コードを再送しました。"]);
    assert.equal(app.mails().length, 2);
    assert.equal(rows(app, "user", "id").length, 1);
    assert.equal(rows(app, "session", "id").length, 0);
  }
});

test("ほかの会員のメールアドレスを入力したとき: お知らせのために作ったコードが合っても、違うコードと同じ文を出す（会員かどうかを分からせない）", async (t) => {
  const { app, tab } = await signingUp(t, LINE);
  addMember(app);
  await toCode(tab, TARO);
  // お知らせのコードは送らないので、知っている値に置き換える（Better Auth は storeOTP: hashed で「SHA-256 の base64url:間違えた回数」を保存する）
  const identifier = `email-verification-otp-${TARO}`;
  const stored = app.db.prepare('SELECT "value" FROM "verification" WHERE "identifier" = ?').get(identifier);
  assert.match(String(stored?.["value"]), /^[\w-]{43}:0$/, "お知らせのコードの保存の形");
  const known = createHash("sha256").update("123456").digest("base64url");
  app.db.prepare('UPDATE "verification" SET "value" = ? WHERE "identifier" = ?').run(`${known}:0`, identifier);
  const page = screen(await tab.post("/signup/verify", { otp: "123456" }));
  assert.deepEqual([page.status, page.errors], [400, { otp: "コードが違います。もう一度入力してください。" }]);
  assert.deepEqual([rows(app, "user", "id"), rows(app, "session", "id")], [[["u1"]], []]);
});

test("入力のあとに、同じメールアドレスの会員ができたとき: ログインさせず、登録済みと伝える", async (t) => {
  for (const sameAccount of [false, true]) {
    t.mock.timers.reset();
    const { app, tab } = await signingUp(t, LINE);
    await toCode(tab);
    // ほかの端末で、同じアドレスの登録が先に済んだ（同じ LINE のアカウントで済んだときも、メールアドレスの登録済みとして伝える）
    addMember(app, { email: NEW });
    if (sameAccount) {
      addAccount(app, "line");
      app.db.prepare('UPDATE "account" SET "accountId" = ?').run("U-1");
    }
    const res = await tab.post("/signup/verify", { otp: lastCode(app) });
    assert.equal(res.location, "/?error=signup_registered", `同じアカウント: ${sameAccount}`);
    assert.deepEqual(rows(app, "session", "id"), []);
    assert.deepEqual(rows(app, "account", "id").length, sameAccount ? 1 : 0);
    assert.deepEqual([tab.cookies.has("signup"), draft(app)], [false, null]);
    assert.equal(tab.cookies.has("better-auth.session_token"), false);
  }
});

test("会員を作るところで、同じメールアドレスかアカウントの登録が先に済んでいたとき: 知らせて、途中の情報を消す", async (t) => {
  for (const [take, location] of [
    [(app: App) => addMember(app, { email: NEW }), "/?error=signup_registered"],
    [
      (app: App) => {
        addMember(app);
        addAccount(app, "line");
        app.db.prepare('UPDATE "account" SET "accountId" = ?').run("U-1");
      },
      "/?error=signup_account_registered",
    ],
  ] as const) {
    t.mock.timers.reset();
    const { app, tab } = await signingUp(t, { ...LINE, email: NEW });
    app.hook.before = (sql) => {
      if (!/FROM "user" WHERE "phoneNumber"/.test(sql)) return;
      app.hook.before = () => {};
      take(app);
    };
    assert.equal((await tab.post("/signup", FORM)).location, location);
    assert.deepEqual([tab.cookies.has("signup"), draft(app)], [false, null]);
    assert.equal(rows(app, "user", "id").length, 1);
  }
});

test("会員を作るところで、電話番号がほかの会員と重なったとき: 確かめたメールアドレスを残し、番号だけ直せば登録できる", async (t) => {
  const { app, tab } = await signingUp(t, GOOGLE);
  await toCode(tab);
  const otp = lastCode(app);
  app.hook.before = (sql) => {
    if (!/^insert into "user"/i.test(sql)) return;
    app.hook.before = () => {};
    addOther(app, { phoneNumber: SHOWN.phone });
  };
  const res = await tab.post("/signup/verify", { otp });
  const page = screen(res);
  assert.deepEqual([page.status, page.title, page.errors], [400, TITLE, { phone: PHONE_TAKEN }]);
  assert.deepEqual(page.values, SHOWN);
  assert.match(res.text, /メールアドレス<span class="tag">確認済み<\/span><\/dt><dd>new@example\.jp<\/dd>/);
  assert.deepEqual(draft(app), { ...GOOGLE, email: NEW, codeVerified: true });
  assert.equal((await tab.post("/signup", { ...FORM, phone: "08011112222" })).location, DONE);
  assert.deepEqual(rows(app, "account", "providerId", "accountId"), [["google", "G-1"]]);
});

test("登録の途中の情報が無いか、期限が切れているときの行き先", async (t) => {
  const { app, tab, tick } = await signingUp(t, LINE);
  const guest = app.browser();
  for (const [browser, location] of [
    [guest, "/"],
    [tab, "/?error=signup_expired"],
  ] as const) {
    if (browser === tab) tick(60 * MINUTE);
    const cookie = tab.cookies.get("signup") ?? "";
    for (const open of [
      () => browser.get("/signup"),
      () => browser.post("/signup", FORM),
      () => browser.get("/signup/verify"),
      () => browser.post("/signup/resend"),
      () => browser.post("/signup/verify", { otp: "123456" }),
    ]) {
      if (browser === tab) tab.cookies.set("signup", cookie);
      assert.equal((await open()).location, location);
    }
  }
  assert.equal((await guest.post("/signup/cancel")).location, "/");
});

test("登録をやめると、途中の情報と Cookie が消える。ログイン中に新規登録の画面を開けば、マイページへ", async (t) => {
  const { app, tab } = await signingUp(t, LINE);
  assert.deepEqual(screen(await tab.get("/signup")).actions.at(-1), "/signup/cancel 登録をやめる");
  assert.equal((await tab.post("/signup/cancel")).location, "/?done=signup_cancelled");
  assert.deepEqual([tab.cookies.has("signup"), draft(app)], [false, null]);
  addMember(app);
  await signIn(app, tab);
  assert.equal((await tab.get("/signup")).location, "/mypage");
});

test("会員登録完了の通知を送れなくても、登録は済ませて再試行待ちにする", async (t) => {
  const { app, tab } = await signingUp(t, { email: NEW });
  const errors = t.mock.method(console, "error", () => {});
  t.mock.method(console, "log", () => {
    throw new Error("送信の障害");
  });
  assert.equal((await tab.post("/signup", FORM)).location, DONE);
  await app.settle();
  assert.deepEqual(rows(app, "user", "email"), [[NEW]]);
  assert.equal(rows(app, "mailOutbox", "id").length, 1);
  assert.equal(errors.mock.calls.length, 1);
  assert.equal(errors.mock.calls[0]?.arguments[0], "通知メールの送信に失敗しました。再試行します");
  assert.match(String(errors.mock.calls[0]?.arguments[1]), /^[0-9a-f-]{36}$/);
  assert.equal(errors.mock.calls[0]?.arguments[2], "Error");
});

test("会員を作れずに失敗したら、エラーにして、理由をログに出す", async (t) => {
  const { app, tab } = await signingUp(t, { email: NEW });
  const errors = t.mock.method(console, "error", () => {});
  app.hook.before = (sql) => {
    if (/^insert into "user"/i.test(sql)) throw new Error("D1 の障害");
  };
  assert.equal((await tab.post("/signup", FORM)).status, 500);
  assert.ok(errors.mock.calls.length > 0);
  assert.deepEqual([rows(app, "user", "id"), draft(app)], [[], { email: NEW }]);
});

const ICON_NOTICE = "ほかの会員に見えます。あとで変更・削除できます。";
const PICTURES = { line: "https://profile.line-scdn.net/0hAb", google: "https://lh3.googleusercontent.com/a/x=s96-c" };
const iconCases: [string, SignUpData, string | null][] = [
  [
    "LINE の名前と画像",
    { ...LINE, username: "ねこ", picture: PICTURES.line },
    `LINE のアイコンを使います。${ICON_NOTICE}`,
  ],
  ["LINE の画像だけ", { ...LINE, picture: PICTURES.line }, `LINE のアイコンを使います。${ICON_NOTICE}`],
  ["Google の画像", { ...GOOGLE, picture: PICTURES.google }, `Google のアイコンを使います。${ICON_NOTICE}`],
  ["画像を受け取れなかった LINE", { ...LINE, username: "ねこ" }, null],
  ["画像を受け取れなかった Google", GOOGLE, null],
];
for (const [name, data, notice] of iconCases) {
  test(`LINE・Google の画像を取り込むときだけ、アイコンの案内を出す（${name}）`, async (t) => {
    const { tab } = await signingUp(t, data);
    const form = await tab.get("/signup");
    assert.equal(form.status, 200);
    if (notice) assert.ok(form.text.includes(`<p>${notice}</p>`), notice);
    else assert.doesNotMatch(form.text, /のアイコンを使います/);
  });
}

for (const username of [undefined, "ねこ"]) {
  test("LINE の名前を編集可能な初期値にする " + String(username), async (t) => {
    const { tab } = await signingUp(t, username ? { ...LINE, username } : LINE);
    const form = await tab.get("/signup");
    assert.equal(form.status, 200);
    assert.ok(form.text.includes('value="' + (username ?? "") + '"'));
    assert.match(form.text, /name="username"/);
  });
}

function iconVersion(text: string) {
  const match = /name="iconVersion" value="([a-f0-9]{64})"/.exec(text);
  assert.ok(match?.[1]);
  return match[1];
}
const photo = new File([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13])], "avatar.png");
test("登録中の画像は本人だけが参照でき、再送と入力修正後に公開する", async (t) => {
  const { app, tab, tick } = await signingUp(t, { ...LINE, username: "猫", picture: PICTURES.line });
  assert.equal(
    (await tab.upload("/signup", { ...FORM, email: NEW, username: " 犬 ", icon: photo })).location,
    "/signup/verify",
  );
  tick(2 * MINUTE);
  await tab.post("/signup/resend");
  const form = await tab.get("/signup");
  assert.match(form.text, /name="username"[^>]*value="犬"/);
  assert.match(form.text, /src="\/signup\/icon"/);
  assert.equal((await app.browser().get("/signup/icon")).status, 404);
  assert.equal((await tab.get("/signup/icon")).status, 200);
  assert.match([...app.icons.keys()].join(), /^drafts\//);
  assert.equal(
    (await tab.post("/signup", { ...FORM, email: NEW, iconVersion: iconVersion(form.text) })).location,
    "/signup/verify",
  );
  assert.equal((await tab.post("/signup/verify", { otp: lastCode(app) })).location, DONE);
  assert.deepEqual(rows(app, "user", "username"), [["犬"]]);
  assert.equal(app.icons.size, 1);
  assert.match([...app.icons.keys()].join(), /^icons\//);
});
test("登録をやめると一時画像を消す", async (t) => {
  const { app, tab } = await signingUp(t, LINE);
  await tab.upload("/signup", { ...FORM, email: NEW, icon: photo });
  assert.equal(app.icons.size, 1);
  await tab.post("/signup/cancel");
  assert.equal(app.icons.size, 0);
});
test("連携先の初期値を解除して登録できる", async (t) => {
  const { app, tab } = await signingUp(t, { ...LINE, email: NEW, username: "猫", picture: PICTURES.line });
  assert.equal((await tab.post("/signup", { ...FORM, username: "", removeIcon: "1" })).location, DONE);
  assert.deepEqual(rows(app, "user", "username", "iconKey"), [[null, null]]);
});
test("メール登録でも公開名を検査し、画像を同時に登録できる", async (t) => {
  const { app, tab } = await signingUp(t, { email: NEW });
  assert.equal((await tab.post("/signup", { ...FORM, username: "<猫>" })).status, 400);
  assert.equal((await tab.upload("/signup", { ...FORM, username: "猫", icon: photo })).location, DONE);
  assert.deepEqual(rows(app, "user", "username"), [["猫"]]);
  assert.equal(app.icons.size, 1);
});

test("変更前の Google 登録途中のメールは下書きとして扱い、コードなしで登録できない", async (t) => {
  const { app, tab } = await signingUp(t, { ...GOOGLE, email: NEW });
  assert.equal(screen(await tab.get("/signup")).values["email"], NEW);
  assert.equal((await tab.post("/signup", FORM)).status, 400);
  await toCode(tab);
  assert.deepEqual(rows(app, "user", "id"), []);
});

test("Google のメールを確認した後の再入力でも画像を差し替え、空のファイル欄で再送できる", async (t) => {
  const { app, tab } = await signingUp(t, { ...GOOGLE, email: NEW, codeVerified: true, picture: PICTURES.google });
  for (const username of ["犬", "猫"]) {
    const bad = await tab.upload("/signup", { ...FORM, username, phone: "", icon: photo });
    assert.equal(bad.status, 400);
    assert.doesNotMatch(bad.text, /Google のアイコンを使います/);
    assert.equal(app.icons.size, 1);
  }
  assert.equal(
    (
      await tab.upload("/signup", {
        ...FORM,
        username: "猫",
        icon: "",
        iconVersion: iconVersion((await tab.get("/signup")).text),
      })
    ).location,
    DONE,
  );
  assert.deepEqual(rows(app, "user", "username"), [["猫"]]);
  assert.equal(app.icons.size, 1);
  assert.match([...app.icons.keys()].join(), /^icons\//);
});

test("公開画像の関連付けでD1が失敗したときは一時画像も公開画像も消す", async (t) => {
  const { app, tab } = await signingUp(t, { email: NEW });
  t.mock.method(console, "error", () => {});
  app.db.exec(`CREATE TRIGGER failIcon BEFORE UPDATE OF iconKey ON user BEGIN SELECT RAISE(ABORT,'D1'); END`);
  assert.equal((await tab.upload("/signup", { ...FORM, icon: photo })).location, "/mypage?done=registered-icon-failed");
  assert.equal(app.icons.size, 0);
});
for (const [username, expected] of [
  [" 後 ", "後"],
  ["", ""],
  ["<不正>", "前"],
] as const) {
  test(
    "入力修正中の不備で以前の確認画面から登録できず、画像と有効な公開名を保持する " + JSON.stringify(username),
    async (t) => {
      const { app, tab } = await signingUp(t, { ...LINE, username: "前" });
      await toCode(tab);
      const otp = lastCode(app);
      assert.equal(
        (await tab.upload("/signup", { ...FORM, email: NEW, username, phone: "", icon: photo })).status,
        400,
      );
      assert.equal((await tab.post("/signup/verify", { otp })).location, "/signup");
      assert.deepEqual(rows(app, "user", "username"), []);
      const back = await tab.get("/signup");
      assert.equal(screen(back).values["username"], expected);
      assert.match(back.text, /src="\/signup\/icon"/);
      assert.equal((await tab.get("/signup/icon")).status, 200);
    },
  );
}
test("ユーザーネームだけを修正しても選択済みの画像を維持する", async (t) => {
  const { app, tab } = await signingUp(t, LINE);
  await tab.upload("/signup", { ...FORM, email: NEW, username: "前", icon: photo });
  const keys = [...app.icons.keys()];
  assert.equal(keys.length, 1);
  assert.equal(
    (
      await tab.post("/signup", {
        ...FORM,
        email: NEW,
        username: "後",
        phone: "",
        iconVersion: iconVersion((await tab.get("/signup")).text),
      })
    ).status,
    400,
  );
  assert.equal(screen(await tab.get("/signup")).values["username"], "後");
  assert.deepEqual([...app.icons.keys()], keys);
  assert.equal((await tab.get("/signup/icon")).status, 200);
});
test("解除と画像が同時に届けば解除を優先する", async (t) => {
  const { app, tab } = await signingUp(t, { email: NEW, picture: PICTURES.google });
  assert.equal((await tab.upload("/signup", { ...FORM, icon: photo, removeIcon: "1" })).location, DONE);
  assert.equal(app.icons.size, 0);
});

test("公開名の修正中に入力を誤っても同じ宛先の4分以内のコードを再利用する", async (t) => {
  const { app, tab, tick } = await signingUp(t, LINE);
  await toCode(tab);
  const otp = lastCode(app);
  assert.equal((await tab.post("/signup", { ...FORM, username: "後", phone: "", email: NEW })).status, 400);
  tick(3 * MINUTE);
  assert.equal((await tab.post("/signup/resend")).location, "/signup");
  await toCode(tab);
  assert.equal(app.mails().length, 1);
  assert.equal((await tab.post("/signup/verify", { otp })).location, DONE);
  assert.deepEqual(rows(app, "user", "username"), [["後"]]);
});
test("別タブで変更した画像は古い登録画面から公開できない", async (t) => {
  const { app, tab } = await signingUp(t, { email: NEW });
  const first = await tab.upload("/signup", { ...FORM, phone: "", icon: photo });
  const stale = await tab.post("/signup", FORM);
  assert.equal(stale.status, 400);
  assert.match(stale.text, /アイコンが変更/);
  const second = await tab.upload("/signup", { ...FORM, phone: "", icon: photo });
  assert.equal((await tab.post("/signup", { ...FORM, iconVersion: iconVersion(first.text) })).status, 400);
  assert.deepEqual(rows(app, "user", "id"), []);
  assert.equal((await tab.post("/signup", { ...FORM, iconVersion: iconVersion(second.text) })).location, DONE);
});

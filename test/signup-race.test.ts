// 新規登録の完了と「登録をやめる」が重なったとき、先に受け付けた方だけが有効になるか（docs/rules.md「会員は、必須の情報が
// そろって確かめられた時点で作る」）。実物の画面の処理を、会員を作る問い合わせの直前で止めて、別のタブの操作を割り込ませる
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { type App, startApp } from "./app.ts";

const EMAIL = "hanako@example.jp";
const FORM = {
  familyName: "佐藤",
  givenName: "花子",
  familyNameKana: "サトウ",
  givenNameKana: "ハナコ",
  phone: "07020000001",
};

/** メールのコードで本人を確かめ、新規登録の画面まで進んだブラウザ */
async function signingUp(t: TestContext) {
  const app = startApp(t);
  const tab = app.browser();
  await tab.post("/login/email", { email: EMAIL });
  const otp = /\d{6}/.exec(app.mails().at(-1)?.subject ?? "")?.[0] ?? assert.fail("コードが届かない");
  assert.equal((await tab.post("/login/email/verify", { otp })).location, "/signup");
  return { app, tab };
}

const count = (app: App, table: "user" | "session" | "verification") =>
  app.db.prepare(`SELECT 1 FROM "${table}"`).all().length;

/** 問い合わせ sql に当たる最初の 1 回の直前に、work を割り込ませる */
function interrupt(app: App, sql: RegExp, work: () => Promise<void> | void) {
  app.hook.before = async (text) => {
    if (!sql.test(text)) return;
    app.hook.before = () => {};
    await work();
  };
}

/** 送った電話番号がほかの会員のものかを調べるところ（途中の情報を読んだ後、受け取る前） */
const CHECK_PHONE = /^SELECT .* FROM "user" WHERE "phoneNumber"/;
/** 会員を作るところ（途中の情報を受け取った後） */
const CREATE_USER = /^insert into "user"/i;

test("割り込みが無ければ登録でき、途中の情報は残らない", async (t) => {
  const { app, tab } = await signingUp(t);
  assert.equal((await tab.post("/signup", FORM)).location, "/mypage?done=registered");
  assert.deepEqual([count(app, "user"), count(app, "session"), count(app, "verification")], [1, 1, 0]);
});

test("会員を作る直前に「登録をやめる」を押しても、やめたと伝えたあとに会員ができることはない", async (t) => {
  const { app, tab } = await signingUp(t);
  let cancelled: string | null = null;
  interrupt(app, CREATE_USER, async () => {
    cancelled = (await tab.post("/signup/cancel")).location;
  });
  const done = await tab.post("/signup", FORM);
  assert.equal(cancelled, "/?error=signup_busy", "受け付けた後なので、やめられなかったと伝える");
  assert.equal(done.location, "/mypage?done=registered");
  assert.deepEqual([count(app, "user"), count(app, "verification")], [1, 0]);
  const other = app.browser();
  assert.match((await other.get("/?error=signup_busy")).text, /会員登録の処理がすでに進んでいたため/);
});

test("登録の処理が途中の情報を受け取る前に「登録をやめる」を押すと、会員はできない", async (t) => {
  const { app, tab } = await signingUp(t);
  let cancelled: string | null = null;
  interrupt(app, CHECK_PHONE, async () => {
    cancelled = (await tab.post("/signup/cancel")).location;
  });
  const done = await tab.post("/signup", FORM);
  assert.equal(cancelled, "/?done=signup_cancelled");
  assert.equal(done.location, "/?error=signup_expired");
  assert.deepEqual([count(app, "user"), count(app, "session"), count(app, "verification")], [0, 0, 0]);
});

test("入力を確かめるあいだに期限が切れると、会員はできない", async (t) => {
  const { app, tab } = await signingUp(t);
  interrupt(app, CHECK_PHONE, () => {
    app.db.prepare('UPDATE "verification" SET "expiresAt" = ?').run(new Date(Date.now() - 1).toISOString());
  });
  assert.equal((await tab.post("/signup", FORM)).location, "/?error=signup_expired");
  assert.equal(count(app, "user"), 0);
});

test("登録の処理が動いているあいだに、もう一度送っても開いても、処理が進んでいると伝え、会員は 1 人だけできる", async (t) => {
  const { app, tab } = await signingUp(t);
  const second: (string | null)[] = [];
  interrupt(app, CREATE_USER, async () => {
    second.push((await tab.post("/signup", FORM)).location, (await tab.get("/signup")).location);
  });
  assert.equal((await tab.post("/signup", FORM)).location, "/mypage?done=registered");
  assert.deepEqual(second, ["/?error=signup_busy", "/?error=signup_busy"]);
  assert.equal(count(app, "user"), 1);
});

test("2 回の送信が、どちらも途中の情報を読んだ後で重なっても、後から受け取ろうとした方は断る", async (t) => {
  const { app, tab } = await signingUp(t);
  const reached = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  let overtaking: ReturnType<typeof tab.post> | undefined;
  // 先の送信が止まっているあいだに、後の送信が追い越して途中の情報を受け取り、会員を作る直前で待つ
  interrupt(app, CHECK_PHONE, async () => {
    interrupt(app, CREATE_USER, () => {
      reached.resolve();
      return resume.promise;
    });
    overtaking = tab.post("/signup", FORM);
    await reached.promise;
  });
  assert.equal((await tab.post("/signup", FORM)).location, "/?error=signup_busy");
  resume.resolve();
  assert.equal((await overtaking)?.location, "/mypage?done=registered");
  assert.equal(count(app, "user"), 1);
});

test("会員を作れずに失敗したら、途中の情報を戻すので、送り直して登録できる", async (t) => {
  const { app, tab } = await signingUp(t);
  const errors = t.mock.method(console, "error", () => {});
  interrupt(app, CREATE_USER, () => {
    throw new Error("D1 の一時的な失敗");
  });
  assert.equal((await tab.post("/signup", FORM)).status, 500);
  assert.ok(errors.mock.callCount() > 0);
  assert.equal(count(app, "user"), 0);
  assert.equal((await tab.post("/signup", FORM)).location, "/mypage?done=registered");
});

test("ほかの会員の電話番号と重なったら、途中の情報を戻すので、番号を直して登録でき、「登録をやめる」も効く", async (t) => {
  for (const cancel of [false, true]) {
    const { app, tab } = await signingUp(t);
    interrupt(app, CREATE_USER, () => {
      app.db
        .prepare(
          'INSERT INTO "user" ("id", "name", "email", "emailVerified", "createdAt", "updatedAt", "phoneNumber") VALUES (?, ?, ?, 1, ?, ?, ?)',
        )
        .run("other", "", "other@example.jp", "d", "d", FORM.phone);
    });
    const taken = await tab.post("/signup", FORM);
    assert.equal(taken.status, 400);
    assert.match(taken.text, /value="佐藤"/, "入力した内容を残す");
    assert.equal(count(app, "user"), 1);
    if (cancel) {
      assert.equal((await tab.post("/signup/cancel")).location, "/?done=signup_cancelled");
      assert.deepEqual([count(app, "user"), count(app, "verification")], [1, 0]);
    } else {
      const done = await tab.post("/signup", { ...FORM, phone: "07020000002" });
      assert.equal(done.location, "/mypage?done=registered");
      assert.deepEqual([count(app, "user"), count(app, "verification")], [2, 0]);
    }
  }
});

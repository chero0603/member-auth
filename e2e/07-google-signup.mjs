// e2e の項目: Google で始めた新規登録と、登録の完了のときの重なり。scripts/e2e.mjs が順に読む（準備と共通の部品は harness.mjs・helpers.mjs）
import { chromium } from "playwright";
import { ANIMATED_GIF } from "./images.mjs";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Client, NEW_EMAIL, SUPPORT_HELP, UA, assertFieldError, codeOf, step, waitMail } from "./helpers.mjs";
import { accountOf, counts, freshPhone, plantSignUp } from "./06-line-signup.mjs";
import { B, db, log, q, resetThrottle, userId } from "./harness.mjs";

await step(
  "Google で始めた新規登録: 戻った時点では会員を作らず、お名前とメールを下書きに入れ、コードを確認した時点で会員とログイン方法を作る",
  async () => {
    const G = new Client(UA.iphone);
    const G_EMAIL = "google.user@example.com";
    plantSignUp(G, {
      account: { providerId: "google", accountId: "google-sub-2" },
      draftEmail: G_EMAIL,
      draft: { familyName: "高橋", givenName: "花子" },
    });
    const before = counts();
    const form = await G.get("/signup");
    assert.match(form.text, /name="username"[^>]*value=""/);
    assert.doesNotMatch(
      form.text,
      /のアイコンを使います/,
      "Google の画像を受け取っていなければ、アイコンの案内を出さない",
    );
    assert.match(form.text, /Google に登録されたお名前を入れています/);
    assert.match(form.text, /id="familyName"[^>]*value="高橋"/);
    assert.match(form.text, /id="givenName"[^>]*value="花子"/);
    assert.match(
      form.text,
      /id="familyNameKana"[^>]*value=""/,
      "読みは Google から受け取らないので、本人に入力してもらう",
    );
    assert.match(form.text, /id="email"[^>]*value="google\.user@example\.com"/);
    assert.doesNotMatch(form.text, /確認済み/);
    resetThrottle();
    const mark = log.length;
    // フォームに識別子を足して送っても使わない（識別子は、Better Auth が確かめたトークンから取ったものだけ）
    const sent = await G.upload("/signup", {
      email: G_EMAIL,
      familyName: "高橋",
      givenName: "花子",
      familyNameKana: "たかはし",
      givenNameKana: "はなこ",
      phone: freshPhone(),
      accountId: "attacker-sub",
      username: "はな",
      icon: { bytes: ANIMATED_GIF, name: "flower.gif", type: "image/gif" },
      providerId: "line",
    });
    assert.equal(sent.location, "/signup/verify");
    assert.deepEqual(counts(), before);
    const otp = codeOf(await waitMail((m) => m.to === G_EMAIL && /ログインコード/.test(m.subject), mark));
    const done = await G.post("/signup/verify", { otp });
    assert.equal(done.location, "/mypage?done=registered");
    const uid = userId(G_EMAIL);
    assert.equal(accountOf("google", "google-sub-2").userId, uid);
    assert.equal(accountOf("google", "attacker-sub"), undefined);
    assert.equal(accountOf("line", "attacker-sub"), undefined);
    assert.deepEqual(counts(), [before[0] + 1, before[1] + 1, before[2] + 1]);
    const me = JSON.parse((await G.get("/api/me")).text);
    assert.equal(me.username, "はな");
    assert.ok(me.iconUrl);
    assert.deepEqual([me.emailVerified, me.familyNameKana, me.onboarded], [true, "タカハシ", true]);
    // 登録した端末として記録し、新しい端末の通知は送らない
    assert.equal(q('SELECT "notifiedAt" FROM "knownDevice" WHERE "userId" = ?', uid)[0].notifiedAt, null);
  },
);

await step(
  "登録の完了の時点で、同じ LINE・Google のアカウントの会員がすでにあれば、会員を作らずに知らせる",
  async () => {
    const first = new Client(UA.iphone);
    const late = new Client(UA.windows);
    const account = { providerId: "google", accountId: "google-sub-race" };
    plantSignUp(first, { account, draftEmail: "race.first@example.com" });
    plantSignUp(late, { account, draftEmail: "race.late@example.com" });
    const names = { familyName: "佐藤", givenName: "次郎", familyNameKana: "サトウ", givenNameKana: "ジロウ" };
    async function finish(client, email) {
      resetThrottle();
      const mark = log.length;
      assert.equal((await client.post("/signup", { ...names, email, phone: freshPhone() })).location, "/signup/verify");
      const otp = codeOf(await waitMail((m) => m.to === email && /ログインコード/.test(m.subject), mark));
      return client.post("/signup/verify", { otp });
    }
    assert.equal((await finish(first, "race.first@example.com")).location, "/mypage?done=registered");
    const before = counts();
    const r = await finish(late, "race.late@example.com");
    assert.equal(r.location, "/?error=signup_account_registered");
    assert.deepEqual(counts(), before, "会員を作らない");
    assert.equal(userId("race.late@example.com"), undefined);
    assert.equal(late.cookies.has("signup"), false, "使えない登録の途中の情報は消す");
    assert.match(
      (await late.get("/?error=signup_account_registered")).text,
      /このアカウントは、すでに会員登録されています/,
    );
    // 同じアカウントを 2 つの会員に付けることは、D1 の一意の索引も止める（同時に送ったとき）
    assert.throws(() =>
      db
        .prepare(
          'INSERT INTO "account" ("id", "accountId", "providerId", "userId", "createdAt", "updatedAt") VALUES (?, ?, ?, ?, ?, ?)',
        )
        .run(
          randomUUID(),
          "google-sub-race",
          "google",
          userId(NEW_EMAIL),
          new Date().toISOString(),
          new Date().toISOString(),
        ),
    );
  },
);

await step(
  "LINE の新規登録で、コードを確かめるあいだに同じメールアドレスの会員ができたら、ログインさせずに知らせる",
  async () => {
    const names = { familyName: "田中", givenName: "三郎", familyNameKana: "タナカ", givenNameKana: "サブロウ" };
    const L = new Client(UA.iphone);
    plantSignUp(L, { account: { providerId: "line", accountId: "U-line-race" } });
    const RACE_EMAIL = "line.race@example.com";
    // 別の端末で先にメールのコードを確認し、会員情報の入力画面で待っている。
    const other = new Client(UA.windows);
    await other.startSignUp(RACE_EMAIL);
    resetThrottle();
    const mark = log.length;
    assert.equal(
      (await L.post("/signup", { ...names, email: RACE_EMAIL, phone: freshPhone() })).location,
      "/signup/verify",
    );
    const code = codeOf(await waitMail((m) => m.to === RACE_EMAIL && /ログインコード/.test(m.subject), mark));
    assert.equal((await other.post("/signup", { ...names, phone: freshPhone() })).location, "/mypage?done=registered");
    const uid = userId(RACE_EMAIL);
    const sessions = () => q('SELECT 1 FROM "session" WHERE "userId" = ?', uid).length;
    const before = sessions();
    const r = await L.post("/signup/verify", { otp: code });
    assert.equal(r.location, "/?error=signup_registered");
    assert.equal(sessions(), before, "確かめたときにできたログイン状態は消す");
    assert.equal((await L.get("/api/me")).status, 401);
    assert.equal(accountOf("line", "U-line-race"), undefined, "LINE のログイン方法は付けない");
    assert.equal(L.cookies.has("signup"), false);
  },
);

await step(
  "LINE の新規登録で、コードを確かめたあとに電話番号がほかの会員のものだと分かったら、番号を直せばコードを入れ直さずに登録できる",
  async () => {
    const names = { familyName: "田中", givenName: "四郎", familyNameKana: "タナカ", givenNameKana: "シロウ" };
    const L = new Client(UA.iphone);
    plantSignUp(L, { account: { providerId: "line", accountId: "U-line-phone" } });
    const PHONE_EMAIL = "line.phone@example.com";
    const phone = freshPhone();
    resetThrottle();
    const mark = log.length;
    assert.equal((await L.post("/signup", { ...names, email: PHONE_EMAIL, phone })).location, "/signup/verify");
    const code = codeOf(await waitMail((m) => m.to === PHONE_EMAIL && /ログインコード/.test(m.subject), mark));
    // そのあいだに、ほかの会員がその番号を登録する
    db.prepare('UPDATE "user" SET "phoneNumber" = ? WHERE "email" = ?').run(phone, "google.user@example.com");
    const r = await L.post("/signup/verify", { otp: code });
    assert.equal(r.status, 400);
    assertFieldError(
      r.text,
      "phone",
      "この電話番号は、ほかの会員情報で登録されています。ご自身の別の会員情報で登録した場合は、そちらでログインしてください。",
    );
    assert.ok(r.text.includes(`確認済み</span></dt><dd>${PHONE_EMAIL}</dd>`), "確かめたメールアドレスは残す");
    assert.ok(r.text.includes(SUPPORT_HELP), "お問い合わせ先を添える");
    assert.doesNotMatch(r.text, /id="email"/);
    const done = await L.post("/signup", { ...names, phone: freshPhone() });
    assert.equal(done.location, "/mypage?done=registered");
    assert.equal(JSON.parse((await L.get("/api/me")).text).email, PHONE_EMAIL);
    assert.equal(accountOf("line", "U-line-phone").userId, userId(PHONE_EMAIL));
  },
);

await step("Google の画像を受け取った新規登録では、アイコンを登録すると知らせる", async () => {
  const G = new Client(UA.iphone);
  plantSignUp(G, {
    picture: "https://lh3.googleusercontent.com/a/e2e=s96-c",
    account: { providerId: "google", accountId: "google-sub-icon" },
    draftEmail: "google.icon@example.com",
  });
  const form = await G.get("/signup");
  assert.ok(form.text.includes("<p>Google のアイコンを使います。ほかの会員に見えます。あとで変更・削除できます。</p>"));
  assert.equal((await G.post("/signup/cancel")).location, "/?done=signup_cancelled");
});

await step("PCでJavaScriptを使わずメール登録・公開プロフィール編集・解除ができる", async () => {
  resetThrottle();
  const client = new Client(UA.windows);
  await client.startSignUp("public.profile@example.com");
  const browser = await chromium.launch();
  try {
    const ctx = await browser.newContext({
      javaScriptEnabled: false,
      userAgent: UA.windows,
      viewport: { width: 1280, height: 900 },
    });
    await ctx.addCookies([...client.cookies].map(([name, value]) => ({ name, value, url: B })));
    const page = await ctx.newPage();
    await page.goto(B + "/signup");
    for (const [name, value] of Object.entries({
      username: "花",
      familyName: "高橋",
      givenName: "花子",
      familyNameKana: "タカハシ",
      givenNameKana: "ハナコ",
      phone: freshPhone(),
    }))
      await page.fill("#" + name, value);
    const photo = { name: "flower.gif", mimeType: "image/gif", buffer: Buffer.from(ANIMATED_GIF) };
    await page.setInputFiles("#icon", photo);
    await page.click("form[action='/signup'] button[type=submit]");
    await page.waitForURL(B + "/mypage?done=registered");
    const profile = page.locator("#public-profile");
    assert.equal(await profile.locator("summary strong").textContent(), "花");
    assert.ok(await profile.locator("summary img").isVisible());
    await profile.locator("summary").press("Enter");
    await page.fill("#username", "春");
    await page.setInputFiles("#icon", photo);
    await page.check("[name=removeIcon]");
    await profile.locator("button[type=submit]").click();
    await page.waitForURL(B + "/mypage?done=public-profile#public-profile");
    assert.equal(await profile.locator("summary strong").textContent(), "春");
    assert.ok(await profile.locator("summary .icon-default").isVisible());
  } finally {
    await browser.close();
  }
});

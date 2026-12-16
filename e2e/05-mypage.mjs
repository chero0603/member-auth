// e2e の項目: マイページの操作（メールアドレス・電話番号・お名前の変更、ほかの端末のログアウト、案内のページ）。scripts/e2e.mjs が順に読む（準備と共通の部品は harness.mjs・helpers.mjs）
import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import {
  A,
  Bdev,
  Client,
  EMAIL,
  HINT,
  NEW_EMAIL,
  OTHER,
  PHONE_A,
  PHONE_A2,
  PHONE_ATTRS,
  SUPPORT_HELP,
  UA,
  anon,
  assertField,
  assertFieldError,
  assertNameFields,
  codeOf,
  mails,
  step,
  waitMail,
} from "./helpers.mjs";
import { ageSessions, db, log, one, resetThrottle, userId } from "./harness.mjs";

await step("メールアドレスを変更する（新しいアドレスにコードを送る）", async () => {
  resetThrottle();
  const badEmail = await A.post("/email/change", { email: "new address@example.com" });
  assert.equal(badEmail.status, 400);
  assertFieldError(badEmail.text, "email", "メールアドレスは、taro@example.com のような形で入力してください。");
  const mark = log.length;
  const sent = await A.post("/email/change", { email: NEW_EMAIL });
  assert.equal(sent.location, "/email/change/code");
  const mail = await waitMail((m) => m.to === NEW_EMAIL, mark);
  assertFieldError(
    (await A.post("/email/change/verify", { otp: "abc" })).text,
    "otp",
    "確認コードは6桁の数字で入力してください。",
  );
  const done = await A.post("/email/change/verify", { otp: codeOf(mail) });
  assert.equal(done.location, "/mypage?done=email");
  const me = JSON.parse((await A.get("/api/me")).text);
  assert.equal(me.email, NEW_EMAIL);
  assert.equal(me.emailVerified, true);
  // 前のアドレスに知らせる（リンクなし。新しいアドレスは伏せる）
  const notice = await waitMail((m) => m.to === EMAIL && /メールアドレスを変更しました/.test(m.subject), mark);
  assert.match(notice.body, /日時：/);
  assert.match(notice.body, /新しいメールアドレス：ta\*+@example\.com/);
  assert.ok(!notice.body.includes(NEW_EMAIL), "新しいアドレスは伏せる");
  assert.match(notice.body, /ログイン画面の「メールアドレスが使えなくなった方」/);
  assert.match(notice.body, /お問い合わせください/);
  assert.doesNotMatch(notice.body, /https?:\/\/|mailto:/);
});

await step(
  "ログイン画面に「メールアドレスが使えなくなった方」を出し、案内のページでほかのログイン方法とお問い合わせ先を案内する",
  async () => {
    const LINK = '<a href="/help/recovery">メールアドレスが使えなくなった方</a>';
    assert.ok((await anon.get("/")).text.includes(LINK), "ログイン画面");
    assert.ok((await anon.get("/login/email")).text.includes(LINK), "メールアドレスでのログインの画面");
    assert.ok(!(await A.get("/email/change")).text.includes(LINK), "メールアドレスの変更の画面には出さない");
    const page = await anon.get("/help/recovery");
    assert.equal(page.status, 200);
    assert.match(page.text, /<h1>メールアドレスが使えなくなった方<\/h1>/);
    assert.match(page.text, /顔・指紋（パスキー）・LINE・Google/);
    assert.match(page.text, /マイページの「ログイン方法」で、メールアドレスの「変更」を押し/);
    assert.match(page.text, /<a href="mailto:support@example\.jp">お問い合わせ<\/a>ください/);
    assert.match(page.text, /電話番号はログインには使いません。ログインして、マイページで電話番号を変更してください。/);
  },
);

await step("ほかの端末をログアウトする", async () => {
  assert.equal((await Bdev.get("/api/me")).status, 200);
  assert.equal((await A.post("/sessions/revoke-others")).location, "/mypage?done=revoked");
  assert.equal((await Bdev.get("/api/me")).status, 401);
  assert.equal((await A.get("/api/me")).status, 200);
});

await step("電話番号とお名前の入力チェック（携帯電話の番号だけ）。API からは変えられない", async () => {
  for (const phone of ["03-1234-5678", "090-1234-567", "+1 415 555 0100"]) {
    const r = await A.post("/phone/change", { phone });
    assert.equal(r.status, 400, phone);
    assertFieldError(r.text, "phone", "携帯電話番号は、070・080・090 で始まる11桁の番号を入力してください。");
  }
  assert.match((await A.post("/phone/change", { phone: PHONE_A.input })).text, /今と同じ電話番号です/);
  const bad = await A.post("/profile", {
    familyName: "山田",
    givenName: " ",
    familyNameKana: "ヤマダ",
    givenNameKana: "Taro",
  });
  assert.equal(bad.status, 400);
  assertFieldError(bad.text, "givenName", "名を入力してください。");
  assertFieldError(bad.text, "givenNameKana", "メイはカタカナで入力してください。");
  for (const field of [{ familyName: "偽名" }, { familyNameKana: "ギメイ" }, { phoneNumber: "09099999999" }]) {
    await A.json("/api/auth/update-user", field);
  }
  const u = one('SELECT "familyName", "familyNameKana", "phoneNumber" FROM "user" WHERE "id" = ?', userId(NEW_EMAIL));
  assert.deepEqual({ ...u }, { familyName: "山田", familyNameKana: "ヤマダ", phoneNumber: PHONE_A.stored });
});

await step("電話番号を変える（確認コードは送らず、入力するだけ。登録のメールアドレスに知らせる）", async () => {
  const mark = log.length;
  const form = await A.get("/phone/change");
  assert.equal(form.status, 200);
  assertField(form.text, "phone", HINT.phone, PHONE_ATTRS);
  assert.ok(form.text.includes(`今の電話番号は ${PHONE_A.stored} です`));
  assert.doesNotMatch(form.text, /SMS|コードを送る/);
  await A.registerPhone(PHONE_A2.input);
  assert.equal(one('SELECT "phoneNumber" FROM "user" WHERE "id" = ?', userId(NEW_EMAIL)).phoneNumber, PHONE_A2.stored);
  assert.ok((await A.get("/mypage?done=phone")).text.includes(PHONE_A2.stored));
  const mail = await waitMail((m) => m.to === NEW_EMAIL && /電話番号を変更しました/.test(m.subject), mark);
  assert.match(mail.body, /電話番号：080\*{4}4444/);
  assert.doesNotMatch(log.slice(mark), /\[sms\]/);
});

await step("ほかの会員が登録している電話番号は受け付けず、その場で知らせる（前の会員からは外さない）", async () => {
  const J = new Client(UA.windows);
  await J.startSignUp(OTHER);
  const mark = log.length;
  const TAKEN =
    /この電話番号は、ほかの会員情報で登録されています。ご自身の別の会員情報で登録した場合は、そちらでログインしてください。/;
  const names = { familyName: "鈴木", givenName: "次郎", familyNameKana: "スズキ", givenNameKana: "ジロウ" };
  // 新規登録でも、電話番号の変更でも受け付けない
  const signup = await J.post("/signup", { ...names, phone: PHONE_A2.input });
  assert.equal(signup.status, 400);
  assert.match(signup.text, TAKEN);
  assert.ok(signup.text.includes(SUPPORT_HELP), "心当たりが無いときのお問い合わせ先を添える");
  assert.equal(userId(OTHER), undefined, "誤りがあれば会員を作らない");
  // 確かめる回数は、同じ IP アドレスから 1 時間に 30 回まで
  db.exec(`UPDATE "throttle" SET "count" = 30 WHERE "key" LIKE 'taken:ip:%'`);
  const limited = await J.post("/signup", { ...names, phone: "090-3333-1111" });
  assert.equal(limited.status, 400);
  assert.match(limited.text, /確認の回数の上限に達しました。/);
  assert.equal(userId(OTHER), undefined);
  db.exec(`DELETE FROM "throttle" WHERE "key" LIKE 'taken:ip:%'`);
  // ほかの番号なら登録できる
  await J.signUp("鈴木", "次郎", "スズキ", "ジロウ", "090-3333-1111");
  const mark2 = log.length;
  const change = await J.post("/phone/change", { phone: PHONE_A2.input });
  assert.equal(change.status, 400);
  assert.match(change.text, TAKEN);
  assert.ok(change.text.includes(SUPPORT_HELP), "電話番号の変更でも、お問い合わせ先を添える");
  assert.equal(one('SELECT "phoneNumber" FROM "user" WHERE "id" = ?', userId(OTHER)).phoneNumber, "09033331111");
  assert.equal(
    one('SELECT "phoneNumber" FROM "user" WHERE "id" = ?', userId(NEW_EMAIL)).phoneNumber,
    PHONE_A2.stored,
    "前の会員からは外さない",
  );
  await sleep(500);
  assert.equal(
    mails(mark).filter((m) => m.to === NEW_EMAIL && /電話番号/.test(m.subject)).length,
    0,
    "前の会員には知らせない",
  );
  assert.equal(mails(mark2).filter((m) => /電話番号/.test(m.subject)).length, 0, "受け付けなかった変更は知らせない");
  // 電話番号の変更でも、確かめる回数は同じ IP アドレスから 1 時間に 30 回まで
  db.exec(`UPDATE "throttle" SET "count" = 30 WHERE "key" LIKE 'taken:ip:%'`);
  const changeLimited = await J.post("/phone/change", { phone: "090-3333-2222" });
  assert.equal(changeLimited.status, 400);
  assert.match(changeLimited.text, /確認の回数の上限に達しました。/);
  assert.equal(one('SELECT "phoneNumber" FROM "user" WHERE "id" = ?', userId(OTHER)).phoneNumber, "09033331111");
  db.exec(`DELETE FROM "throttle" WHERE "key" LIKE 'taken:ip:%'`);
});

await step("本人確認の画面に SMS は出さない（メールのコードで確認する）", async () => {
  ageSessions(userId(NEW_EMAIL));
  assert.equal((await A.get("/profile")).location, "/reauth");
  const page = await A.get("/reauth");
  assert.doesNotMatch(page.text, /SMS/);
  assert.equal((await A.post("/reauth/phone")).status, 404);
  resetThrottle();
  const mark = log.length;
  assert.equal((await A.post("/reauth/email")).status, 200);
  const mail = await waitMail((m) => m.to === NEW_EMAIL && /ログインコード/.test(m.subject), mark);
  const done = await A.post("/reauth/email/verify", { otp: codeOf(mail) });
  assert.equal(done.location, "/reauth/done");
  assert.equal((await A.get("/reauth/done")).location, "/profile");
  assert.equal((await A.get("/profile")).status, 200);
});

await step("お名前の変更でセイ・メイも変えられ、カナの無い会員は次に開いたときに求められる", async () => {
  // 前の step の本人確認で、ログインから10分以内になっている
  const form = await A.get("/profile");
  assertNameFields(form.text);
  assert.match(form.text, /id="familyNameKana"[^>]*value="ヤマダ"/);
  const done = await A.post("/profile", {
    familyName: "山田",
    givenName: "太郎",
    familyNameKana: "ﾔﾏﾀﾞ",
    givenNameKana: "たろー",
  });
  assert.equal(done.location, "/mypage?done=profile");
  const uid = userId(NEW_EMAIL);
  const kana = one('SELECT "familyNameKana", "givenNameKana" FROM "user" WHERE "id" = ?', uid);
  assert.deepEqual({ ...kana }, { familyNameKana: "ヤマダ", givenNameKana: "タロー" });
  // 読みが無い会員（この変更より前に登録した会員など）は、マイページを開くと読みだけを求められる
  db.prepare('UPDATE "user" SET "familyNameKana" = NULL WHERE "id" = ?').run(uid);
  assert.equal((await A.get("/mypage")).location, "/onboarding");
  const onboarding = await A.get("/onboarding");
  assert.match(onboarding.text, /id="familyNameKana"/);
  assert.doesNotMatch(onboarding.text, /id="familyName"|id="phone"/, "登録済みの項目は入力させない");
  const fixed = await A.post("/onboarding", { familyNameKana: "やまだ", givenNameKana: "たろう" });
  assert.equal(fixed.location, "/mypage?done=registered");
  assert.equal((await A.get("/mypage")).status, 200);
});

await step("公開プロフィールで本人確認なしにユーザーネームを登録・変更・削除する", async () => {
  const username = async () => JSON.parse((await A.get("/api/me")).text).username;
  assert.equal(await username(), null);
  assert.match((await A.get("/mypage")).text, /href="\/public-profile"/);
  assert.equal((await anon.get("/public-profile")).status, 302);
  for (const value of ["星 ⭐", "猫"]) {
    assert.equal((await A.post("/public-profile", { username: value })).location, "/public-profile?saved=1");
    assert.equal(await username(), value);
    assert.ok((await A.get("/public-profile")).text.includes('value="' + value + '"'));
  }
  const bad = await A.post("/public-profile", { username: "<猫>" });
  assert.equal(bad.status, 400);
  assertFieldError(
    bad.text,
    "username",
    "ユーザーネームに「&lt;」「&gt;」や制御文字、文字の向きを変える文字は使えません。",
  );
  assert.equal(await username(), "猫");
  assert.equal((await A.post("/public-profile/delete", {})).status, 302);
  assert.equal(await username(), null);
});

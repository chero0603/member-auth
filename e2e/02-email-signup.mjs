// e2e の項目: メールのコードでの会員登録、コードの再送、新規登録の途中。scripts/e2e.mjs が順に読む（準備と共通の部品は harness.mjs・helpers.mjs）
import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import {
  A,
  CODE_ATTRS,
  Client,
  EMAIL,
  HINT,
  PHONE_A,
  PHONE_ATTRS,
  UA,
  assertField,
  assertFieldError,
  assertNameFields,
  codeOf,
  fullWidth,
  logWithoutMails,
  mails,
  step,
  waitMail,
} from "./helpers.mjs";
import { B, db, log, one, q, resetThrottle, rewindThrottle, throttleKey, userId, waitOf } from "./harness.mjs";

await step("メールのコードで会員登録（端末A）。会員は入力がそろってから作り、登録直後は通知しない", async () => {
  const entry = await A.get("/login/email");
  assertField(entry.text, "email", HINT.email, ['type="email"', 'autocomplete="email"', 'inputmode="email"']);
  const badEmail = await A.post("/login/email", { email: "taro@example" });
  assert.equal(badEmail.status, 400);
  assertFieldError(badEmail.text, "email", "メールアドレスは、taro@example.com のような形で入力してください。");
  assert.match(badEmail.text, /value="taro@example"/, "入力した内容は残す");
  const mark = log.length;
  // 前後の空白・大文字は直してから送る
  const sent = await A.post("/login/email", { email: ` ${EMAIL.toUpperCase()} ` });
  assert.equal(sent.location, "/login/email/code");
  const mail = await waitMail((m) => m.to === EMAIL, mark);
  assert.match(mail.body, /5分/);
  assert.doesNotMatch(mail.body, /https?:\/\//, "メールにリンクを入れない");
  const codePage = await A.get("/login/email/code");
  assertField(codePage.text, "otp", HINT.code, CODE_ATTRS);
  const short = await A.post("/login/email/verify", { otp: "12345" });
  assertFieldError(short.text, "otp", "確認コードは6桁の数字で入力してください。");
  assert.match(short.text, /<input id="otp"[^>]*value="12345"/, "入力した内容は残す");
  const wrong = await A.post("/login/email/verify", { otp: codeOf(mail) === "000000" ? "111111" : "000000" });
  assert.equal(wrong.status, 400);
  assertFieldError(wrong.text, "otp", "コードが違います。もう一度入力してください。");
  assert.match(wrong.text, /<input id="otp"[^>]*value="(000000|111111)"/, "入力した内容は残す");
  // 全角の数字や空白が入っていても、直してから確かめる
  const code = codeOf(mail);
  const counts = () => ["user", "account", "session"].map((t) => one(`SELECT count(*) AS "n" FROM "${t}"`).n);
  const before = counts();
  const ok = await A.post("/login/email/verify", { otp: `${fullWidth(code.slice(0, 3))} ${code.slice(3)}` });
  // 会員はまだ作らず、新規登録の画面へ進む（転送先に入力した内容を入れない）
  assert.equal(ok.location, "/signup");
  assert.deepEqual(counts(), before, "user・account・session の行は増えない");
  assert.equal(userId(EMAIL), undefined);
  assert.equal((await A.get("/api/me")).status, 401, "登録の途中の Cookie はセッションの代わりにならない");
  assert.equal((await A.get("/mypage")).location, "/");
  // 登録の途中の情報: Cookie は推測できない乱数で、D1 にはそのハッシュだけを 1 時間の期限つきで置く
  const signupCookie = ok.headers.getSetCookie().find((c) => c.startsWith("signup="));
  assert.ok(signupCookie, "登録の途中の Cookie");
  // Cookie は途中の情報（1 時間）より 1 日長く持つ（期限が過ぎたあとに開いても、ログイン画面で知らせられるように）
  for (const attr of [/HttpOnly/i, /SameSite=Lax/i, /Path=\//, /Max-Age=90000/]) assert.match(signupCookie, attr);
  const token = A.cookies.get("signup");
  assert.ok(Buffer.from(token, "base64url").length >= 32, "32 バイト以上の乱数");
  const attempts = q('SELECT * FROM "verification" WHERE "identifier" LIKE ?', "signup:%");
  assert.equal(attempts.length, 1);
  assert.ok(!JSON.stringify(attempts).includes(token), "Cookie の値そのものは D1 に置かない");
  const ttl = Date.parse(attempts[0].expiresAt) - Date.now();
  assert.ok(ttl > 59 * 60_000 && ttl <= 60 * 60_000, `期限は約 1 時間後（${ttl}）`);
  const form = await A.get("/signup");
  assertNameFields(form.text);
  assertField(form.text, "phone", HINT.phone, PHONE_ATTRS);
  assert.match(
    form.text,
    /<script src="\/assets\/field-rules\.js" defer><\/script><script src="\/assets\/form\.js" defer>/,
  );
  assert.doesNotMatch(form.text, /SMS|確認コード/, "電話番号には確認コードを送らない");
  assert.doesNotMatch(form.text, /id="email"/, "確認済みのメールアドレスは入力させない");
  assert.match(form.text, /確認済み<\/span><\/dt><dd>taro@example\.com<\/dd>/);
  assert.match(form.text, /登録をやめる/);
  // 入力の誤りはまとめて知らせる
  const bad = await A.post("/signup", {
    familyName: "",
    givenName: "太郎",
    familyNameKana: "山田",
    givenNameKana: "",
    phone: "03-1234-5678",
  });
  assert.equal(bad.status, 400);
  assertFieldError(bad.text, "familyName", "姓を入力してください。");
  assertFieldError(bad.text, "familyNameKana", "セイはカタカナで入力してください。");
  assertFieldError(bad.text, "givenNameKana", "メイを入力してください。");
  assertFieldError(bad.text, "phone", "携帯電話番号は、070・080・090 で始まる11桁の番号を入力してください。");
  assert.match(bad.text, /<input id="givenName"[^>]*value="太郎"/, "入力した内容は残す");
  assert.match(bad.text, /<input id="phone"[^>]*value="0312345678"/, "電話番号はハイフンを取り除いて戻す");
  assert.doesNotMatch(bad.text, /<input id="givenName"[^>]*aria-invalid/, "誤りの無い欄には付けない");
  assert.deepEqual(counts(), before, "誤りがあれば会員を作らない");
  // セイ・メイはひらがなで入力しても、カタカナに直して登録する
  await A.signUp("山田", "太郎", "やまだ", "たろう", PHONE_A.input);
  // 登録の途中の情報は消え、同じ Cookie ではもう一度完了できない
  assert.equal(q('SELECT 1 FROM "verification" WHERE "identifier" LIKE ?', "signup:%").length, 0);
  assert.equal(A.cookies.get("signup"), token, "済んだことの印を指す Cookie だけは、期限まで残す");
  const replay = new Client(UA.iphone);
  replay.cookies.set("signup", token);
  const again = await replay.post("/signup", {
    familyName: "山田",
    givenName: "太郎",
    familyNameKana: "ヤマダ",
    givenNameKana: "タロウ",
    phone: "090-1111-9999",
  });
  assert.equal(again.location, "/?error=signup_busy");
  const marks = q('SELECT "value" FROM "verification" WHERE "identifier" LIKE ?', "signup-claimed:%");
  assert.deepEqual(
    marks.map((r) => r.value),
    [""],
    "済んだことの印だけを残し、会員の情報は残さない",
  );
  assert.equal(counts()[0], before[0] + 1, "会員は 1 人だけ増える");
  const page = await A.get("/mypage?done=registered");
  assert.equal(page.status, 200);
  assert.match(page.text, /会員登録が完了しました/);
  // ログイン方法がメールアドレスだけなので、ほかのログイン方法の登録を勧める
  assert.match(
    page.text,
    /メールアドレスが使えなくなったときのために、顔・指紋、LINE、Google のどれかも登録しておくと/,
  );
  assert.ok(page.text.includes(EMAIL));
  assert.ok(page.text.includes("山田 太郎"));
  assert.ok(page.text.includes("ヤマダ タロウ"), "お名前（カナ）を出す");
  assert.ok(page.text.includes(PHONE_A.stored), "電話番号はハイフンなしの 11 桁で出す");
  assert.doesNotMatch(page.text, /電話番号（SMS）/, "ログイン方法の一覧に電話番号を出さない");
  assert.match(page.text, /href="\/mypage\?edit=customer#customer"/, "お客様情報から電話番号を変えられる");
  const me = JSON.parse((await A.get("/api/me")).text);
  assert.equal(me.username, null);
  assert.equal(me.onboarded, true);
  assert.equal(me.phoneNumber, PHONE_A.stored);
  assert.equal("phoneNumberVerified" in me, false);
  assert.equal(one('SELECT "phoneNumber" FROM "user" WHERE "id" = ?', userId(EMAIL)).phoneNumber, PHONE_A.stored);
  assert.equal(me.familyName, "山田");
  assert.deepEqual([me.familyNameKana, me.givenNameKana], ["ヤマダ", "タロウ"]);
  assert.ok(page.text.includes("iPhone・Safari"));
  const devices = q('SELECT "notifiedAt" FROM "knownDevice" WHERE "userId" = ?', userId(EMAIL));
  assert.equal(devices.length, 1);
  assert.equal(devices[0].notifiedAt, null);
  // 登録の完了を知らせ、電話番号だけの通知は送らない。SMS も送らない
  const notice = await waitMail((m) => m.to === EMAIL && /会員登録が完了しました/.test(m.subject), mark);
  assert.match(notice.body, /日時：/);
  assert.doesNotMatch(notice.body, /電話番号|https?:\/\/|mailto:/);
  await sleep(300);
  assert.equal(mails(mark).filter((m) => /電話番号を登録しました/.test(m.subject)).length, 0);
  await sleep(1000);
  assert.equal(mails(mark).filter((m) => /新しい端末/.test(m.subject)).length, 0);
  assert.doesNotMatch(log.slice(mark), /\[sms\]/);
  // 途中の情報（メールアドレス・電話番号）を wrangler のログに出さない（確認コードなどのメールの行は除く）
  const plain = logWithoutMails(mark).toLowerCase();
  for (const v of [EMAIL, PHONE_A.stored, PHONE_A.input]) assert.ok(!plain.includes(v), `ログに ${v} を出さない`);
});

await step("コードの再送: 送ったばかりなら送らずに前のコードを使ってもらい、間隔は30秒・60秒…と延ばす", async () => {
  const key = throttleKey("otp:email:", EMAIL);
  const C1 = new Client(UA.iphone);
  // 送った直後に同じアドレスを入力し直しても、エラーにせずコードの入力画面へ（新しいコードは送らない）
  let mark = log.length;
  const again = await C1.post("/login/email", { email: EMAIL });
  assert.equal(again.location, "/login/email/code");
  const page = await C1.get("/login/email/code");
  const wait = waitOf(page.text);
  assert.ok(wait > 0 && wait <= 30, `最初の再送は30秒以内に押せる（${wait}）`);
  assert.match(page.headers.get("content-security-policy"), /script-src 'self'/);
  assert.match(page.text, /\/assets\/resend\.js/);
  assert.equal((await fetch(`${B}/assets/resend.js`)).status, 200);
  // 早く押しても赤いエラーにはせず、前のコードが使えると案内する
  const early = await C1.post("/login/email/resend");
  assert.equal(early.status, 200);
  assert.match(early.text, /少し前に送ったコードがまだ使えます/);
  await sleep(300);
  assert.equal(mails(mark).filter((m) => m.to === EMAIL).length, 0, "送っていない");
  // 30秒たつと再送でき、次の再送は60秒あける
  rewindThrottle(key, 30);
  mark = log.length;
  const resent = await C1.post("/login/email/resend");
  assert.match(resent.text, /コードを再送しました/);
  await waitMail((m) => m.to === EMAIL, mark);
  assert.ok(waitOf(resent.text) > 30 && waitOf(resent.text) <= 60, `2回目の再送は60秒（${waitOf(resent.text)}）`);
  // 送るかどうかの判定（SQL）でも、2回目の再送は60秒、3回目以降は120秒あける（10 秒前には送らない）。
  // 送った回数は、最初に送ってから 1 時間の窓の中で数える（窓の始まりは変えない）
  const windowStart = () => one('SELECT "windowStart" FROM "throttle" WHERE "key" = ?', key).windowStart;
  const start = windowStart();
  for (const gap of [60, 120, 120]) {
    rewindThrottle(key, gap - 10);
    assert.match((await C1.post("/login/email/resend")).text, /少し前に送ったコードがまだ使えます/, `${gap}秒たつ前`);
    rewindThrottle(key, 10);
    mark = log.length;
    assert.match((await C1.post("/login/email/resend")).text, /コードを再送しました/, `${gap}秒たったとき`);
    await waitMail((m) => m.to === EMAIL, mark);
  }
  assert.equal(windowStart(), start);
  // 1時間の上限に達したら、いつから送れるかを時刻で知らせる
  db.prepare('UPDATE "throttle" SET "count" = 5, "lastAt" = "lastAt" - 600000 WHERE "key" = ?').run(key);
  const max = await C1.post("/login/email/resend");
  assert.equal(max.status, 400);
  assert.match(max.text, /送信回数の上限に達しました。(明日 )?\d{2}:\d{2}以降にお試しください。/);
  assert.ok(waitOf(max.text) > 120);

  // 同時に送っても、回数制限をすり抜けない。同じ宛先へ同時に 10 件送っても、送るのは 1 通
  // （ほかは送ったばかりとして扱い、コードの入力画面へ）
  resetThrottle();
  mark = log.length;
  const same = await Promise.all(
    Array.from({ length: 10 }, () => new Client(UA.iphone).post("/login/email", { email: "race@example.jp" })),
  );
  assert.deepEqual([...new Set(same.map((r) => r.location))], ["/login/email/code"]);
  await sleep(1500);
  assert.equal(mails(mark).filter((m) => m.to === "race@example.jp").length, 1, "同じ宛先へ送ったのは 1 通");
  // 同じ IP から別々の宛先へ同時に 40 件送っても、送るのは 1 時間の上限の 30 通まで（残りの 10 件は上限の案内）
  resetThrottle();
  mark = log.length;
  const many = await Promise.all(
    Array.from({ length: 40 }, (_, i) => new Client(UA.iphone).post("/login/email", { email: `race${i}@example.jp` })),
  );
  assert.equal(many.filter((r) => r.status === 400 && /送信回数の上限に達しました/.test(r.text)).length, 10);
  // 1 つでも制限にかかれば、どの記録にも数えない（止めた 10 件は、宛先ごとの記録にも残らない）
  assert.equal(one(`SELECT count(*) AS "n" FROM "throttle" WHERE "key" LIKE 'otp:email:%'`).n, 30);
  await sleep(1500);
  assert.equal(
    mails(mark).filter((m) => /^race\d+@example\.jp$/.test(m.to)).length,
    30,
    "同じ IP から送ったのは 30 通",
  );
  // 最初に送ってから 1 時間たてば、数え直す
  db.prepare(`UPDATE "throttle" SET "windowStart" = "windowStart" - 3600000 WHERE "key" LIKE 'otp:ip:%'`).run();
  const later = await new Client(UA.iphone).post("/login/email", { email: "race-later@example.jp" });
  assert.equal(later.location, "/login/email/code");
  assert.deepEqual(
    q(`SELECT "count" FROM "throttle" WHERE "key" LIKE 'otp:ip:%'`).map((r) => r.count),
    [1],
  );
  resetThrottle();
});

await step(
  "新規登録の途中: 無い・期限切れ・やめたときはログイン画面へ。ほかの端末で先に済んだら会員を増やさない",
  async () => {
    const S = new Client(UA.iphone);
    const SIGNUP_EMAIL = "hanako.signup@example.com";
    const names = { familyName: "佐藤", givenName: "花子", familyNameKana: "サトウ", givenNameKana: "ハナコ" };
    const attempts = () => q('SELECT 1 FROM "verification" WHERE "identifier" LIKE ?', "signup:%").length;
    const expire = () =>
      db
        .prepare('UPDATE "verification" SET "expiresAt" = ? WHERE "identifier" LIKE ?')
        .run(new Date(Date.now() - 1000).toISOString(), "signup:%");
    // 登録の途中の情報が無ければログイン画面へ、ログイン中ならマイページへ
    assert.equal((await S.get("/signup")).location, "/");
    assert.equal((await S.post("/signup", { ...names, phone: "070-2000-0001" })).location, "/");
    assert.equal((await A.get("/signup")).location, "/mypage");
    // 期限（1時間）が過ぎたら、開いても送っても、ログイン画面でもう一度始めるよう案内する
    await S.startSignUp(SIGNUP_EMAIL);
    expire();
    assert.equal((await S.post("/signup", { ...names, phone: "070-2000-0001" })).location, "/?error=signup_expired");
    assert.equal(userId(SIGNUP_EMAIL), undefined);
    await S.startSignUp(SIGNUP_EMAIL);
    expire();
    assert.equal((await S.get("/signup")).location, "/?error=signup_expired");
    assert.equal(attempts(), 0, "期限の過ぎた途中の情報は消す");
    assert.match((await S.get("/?error=signup_expired")).text, /有効期限（1時間）が切れました/);
    // 「登録をやめる」で途中の情報を消し、ログイン画面に戻る
    await S.startSignUp(SIGNUP_EMAIL);
    assert.equal((await S.post("/signup/cancel")).location, "/?done=signup_cancelled");
    assert.equal(attempts(), 0);
    assert.equal(S.cookies.has("signup"), false);
    assert.equal((await S.get("/signup")).location, "/");
    assert.match((await S.get("/?done=signup_cancelled")).text, /会員登録をやめました/);
    // ほかの端末で先に登録が済んだら、会員を作らずに知らせる（D1 の一意の制約に当たっても 500 にしない）
    await S.startSignUp(SIGNUP_EMAIL);
    const mark = log.length;
    const S2 = new Client(UA.windows);
    await S2.signUpByEmail(SIGNUP_EMAIL, "佐藤", "花子", "サトウ", "ハナコ", "070-2000-0002");
    const late = await S.post("/signup", { ...names, phone: "070-2000-0003" });
    assert.equal(late.location, "/?error=signup_registered");
    assert.equal(q('SELECT 1 FROM "user" WHERE "email" = ?', SIGNUP_EMAIL).length, 1);
    assert.equal(q('SELECT 1 FROM "user" WHERE "phoneNumber" = ?', "07020000003").length, 0);
    assert.equal(attempts(), 0);
    assert.equal((await S.get("/api/me")).status, 401);
    assert.match((await S.get("/?error=signup_registered")).text, /すでに会員登録されています/);
    const plain = logWithoutMails(mark).toLowerCase();
    for (const v of [SIGNUP_EMAIL, "07020000003"]) assert.ok(!plain.includes(v), `ログに ${v} を出さない`);
  },
);

// e2e の項目: LINE で始めた新規登録。scripts/e2e.mjs が順に読む（準備と共通の部品は harness.mjs・helpers.mjs）
import { ANIMATED_GIF } from "./images.mjs";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import { db, log, one, q, resetThrottle, rewindThrottle, throttleKey, userId } from "./harness.mjs";
import {
  CODE_ATTRS,
  Client,
  HINT,
  NEW_EMAIL,
  UA,
  assertField,
  assertFieldError,
  codeOf,
  mails,
  step,
  waitMail,
} from "./helpers.mjs";

export let freshPhones = 0;
/** ほかの会員と重ならない電話番号 */
export const freshPhone = () => `0702100${String(freshPhones++).padStart(4, "0")}`;

/**
 * LINE・Google から戻ったときと同じ登録の途中の情報を D1 に置き、それを指す Cookie を client に持たせる
 * （src/infra/social-signup.ts と同じ形。識別子は Better Auth が確かめたトークンから取ったものという想定）
 */
export function plantSignUp(client, data) {
  const token = randomBytes(32).toString("base64url");
  const now = Date.now();
  db.prepare(
    'INSERT INTO "verification" ("id", "identifier", "value", "expiresAt", "createdAt", "updatedAt") VALUES (?, ?, ?, ?, ?, ?)',
  ).run(
    randomUUID(),
    `signup:${createHash("sha256").update(token).digest("hex")}`,
    JSON.stringify(data),
    new Date(now + 3600_000).toISOString(),
    new Date(now).toISOString(),
    new Date(now).toISOString(),
  );
  client.cookies.set("signup", token);
}
export const counts = () => ["user", "account", "session"].map((t) => one(`SELECT count(*) AS "n" FROM "${t}"`).n);
export const accountOf = (providerId, accountId) =>
  one('SELECT "userId" FROM "account" WHERE "providerId" = ? AND "accountId" = ?', providerId, accountId);

await step(
  "LINE で始めた新規登録: 戻った時点では会員を作らず、入力とメールのコードを確かめた時点で会員とログイン方法を作る",
  async () => {
    const L = new Client(UA.iphone);
    plantSignUp(L, { username: "ねこ", account: { providerId: "line", accountId: "U-line-1" } });
    const before = counts();
    // LINE・Google のコールバックは、会員を作らずに ?error=SIGNUP_REQUIRED でログイン画面に戻る。ログイン画面は /signup へ回す
    assert.equal((await L.get("/?error=SIGNUP_REQUIRED&error_description=SIGNUP_REQUIRED")).location, "/signup");
    const form = await L.get("/signup");
    assert.match(form.text, /name="username"[^>]*value="ねこ"/);
    assert.doesNotMatch(
      form.text,
      /のアイコンを使います/,
      "LINE の画像を受け取っていなければ、アイコンの案内を出さない",
    );
    for (const id of ["familyName", "givenName", "familyNameKana", "givenNameKana", "email", "phone"]) {
      assert.match(form.text, new RegExp(`id="${id}"`), id);
    }
    assertField(form.text, "email", HINT.email, ['type="email"', 'autocomplete="email"']);
    assert.match(form.text, /確認コードを送る/);
    assert.match(form.text, /登録をやめる/);
    assert.equal((await L.get("/api/me")).status, 401);
    resetThrottle();
    const mark = log.length;
    const LINE_EMAIL = "line.user@example.com";
    const entered = {
      familyName: "鈴木",
      givenName: "一郎",
      familyNameKana: "すずき",
      givenNameKana: "イチロウ",
      email: LINE_EMAIL,
      phone: "070-1234-0000",
    };
    const sent = await L.upload("/signup", {
      ...entered,
      username: "こねこ",
      icon: { bytes: ANIMATED_GIF, name: "cat.gif", type: "image/gif" },
    });
    assert.equal(sent.location, "/signup/verify");
    const page = await L.get("/signup/verify");
    assertField(page.text, "otp", HINT.code, CODE_ATTRS);
    assert.match(page.text, /に6桁のコードを送りました/);
    await waitMail((m) => m.to === LINE_EMAIL && /認証コード/.test(m.subject), mark);
    assert.deepEqual(counts(), before, "コードを確かめるまで会員を作らない");
    // 「入力した内容を直す」で戻ると前の入力が残り、送り先を変えずに送り直しても、新しいコードは送らない（届いたコードが使える）
    const mark2 = log.length;
    rewindThrottle(throttleKey("otp:email:", LINE_EMAIL), 600);
    assert.equal((await L.post("/signup/resend")).status, 200);
    const mail = codeOf(await waitMail((m) => m.to === LINE_EMAIL && /認証コード/.test(m.subject), mark2));
    const afterResend = log.length;
    const back = await L.get("/signup");
    assert.match(back.text, /name="username"[^>]*value="こねこ"/);
    assert.equal((await L.get("/signup/icon")).status, 200);
    assert.match(back.text, /value="line\.user@example\.com"/, "前の入力を残す");
    assert.match(back.text, /id="phone"[^>]*value="07012340000"/, "入力した電話番号を残す");
    const version = /name="iconVersion" value="([a-f0-9]{64})"/.exec(back.text)?.[1];
    assert.ok(version);
    assert.equal((await L.post("/signup", { ...entered, iconVersion: version })).location, "/signup/verify");
    await sleep(300);
    assert.equal(mails(afterResend).length, 0, "送り直していない");
    // コードを間違えたら、入力し直す（入力した内容は残す）
    const wrong = await L.post("/signup/verify", { otp: mail === "000000" ? "111111" : "000000" });
    assert.equal(wrong.status, 400);
    assertFieldError(wrong.text, "otp", "コードが違います。もう一度入力してください。");
    assert.match(wrong.text, /<input id="otp"[^>]*value="(000000|111111)"/, "入力した内容は残す");
    const short = await L.post("/signup/verify", { otp: "１２３" });
    assertFieldError(short.text, "otp", "確認コードは6桁の数字で入力してください。");
    assert.match(short.text, /<input id="otp"[^>]*value="123"/, "整形して残す");
    const done = await L.post("/signup/verify", { otp: mail });
    assert.equal(done.location, "/mypage?done=registered");
    const notice = await waitMail((m) => m.to === LINE_EMAIL && /会員登録が完了しました/.test(m.subject), mark);
    assert.match(notice.body, /日時：/);
    assert.doesNotMatch(notice.body, /電話番号|https?:\/\/|mailto:/);
    await sleep(300);
    assert.equal(mails(mark).filter((m) => /電話番号を登録しました/.test(m.subject)).length, 0);
    const me = JSON.parse((await L.get("/api/me")).text);
    assert.equal(me.username, "こねこ");
    assert.ok(me.iconUrl);
    assert.deepEqual(
      {
        email: me.email,
        emailVerified: me.emailVerified,
        phone: me.phoneNumber,
        name: `${me.familyName} ${me.givenName}`,
        kana: `${me.familyNameKana} ${me.givenNameKana}`,
        onboarded: me.onboarded,
      },
      {
        email: LINE_EMAIL,
        emailVerified: true,
        phone: "07012340000",
        name: "鈴木 一郎",
        kana: "スズキ イチロウ",
        onboarded: true,
      },
    );
    assert.equal(accountOf("line", "U-line-1").userId, userId(LINE_EMAIL), "LINE のログイン方法を付ける");
    assert.deepEqual(counts(), [before[0] + 1, before[1] + 1, before[2] + 1]);
    const marks = q('SELECT 1 FROM "verification" WHERE "identifier" LIKE ?', "signup:%");
    assert.equal(marks.length, 0, "登録の途中の情報は残さない");
    assert.doesNotMatch(log.slice(mark), /\[sms\]/);
  },
);

await step(
  "LINE の新規登録で、ほかの会員のメールアドレスを入力しても画面の応答は同じ。そのアドレスにはコードの代わりにお知らせを送る",
  async () => {
    const takenEmail = NEW_EMAIL;
    const freeEmail = "line.free@example.com";
    const names = { familyName: "山田", givenName: "花子", familyNameKana: "ヤマダ", givenNameKana: "ハナコ" };
    const before = counts();
    /** 登録の途中から、メールアドレスを入力してコードの画面まで進む */
    const enter = async (email, accountId) => {
      const P = new Client(UA.iphone);
      plantSignUp(P, { account: { providerId: "line", accountId } });
      const sent = await P.post("/signup", { ...names, email, phone: freshPhone() });
      return { P, sent, page: await P.get("/signup/verify") };
    };
    resetThrottle();
    // 会員本人が、先に認証コードを受け取っている
    const member = new Client(UA.windows);
    const markMember = log.length;
    await member.post("/login/email", { email: takenEmail });
    const memberCode = codeOf(await waitMail((m) => m.to === takenEmail && /認証コード/.test(m.subject), markMember));
    rewindThrottle(throttleKey("otp:email:", takenEmail), 600);
    const mark = log.length;
    const taken = await enter(takenEmail, "U-line-taken");
    const free = await enter(freeEmail, "U-line-free");
    // 状態コード・転送先・コードの画面の文は同じ（伏せたメールアドレスだけが違う）
    assert.deepEqual([taken.sent.status, taken.sent.location], [free.sent.status, free.sent.location]);
    // 伏せたメールアドレス（宛先の行）だけを同じ文字に置き換えて比べる
    // 再送できるまでの秒数は、送った時刻が少し違うので揃える
    const unmask = (html) =>
      html
        .replace(/<p>[^<]*に6桁のコードを送りました。/, "<p>＊に6桁のコードを送りました。")
        .replace(/data-wait="\d+"/, 'data-wait="N"');
    assert.equal(unmask(taken.page.text), unmask(free.page.text));
    // 会員のアドレスにはコードを送らず、お知らせ（リンクなし）を送る。会員のいないアドレスにはコードを送る
    const notice = await waitMail((m) => m.to === takenEmail, mark);
    assert.equal(notice.subject, "【会員サービス】会員登録についてのお知らせ");
    assert.match(
      notice.body,
      /このメールアドレスは会員登録済みです。メールアドレスでログインしてから、マイページで LINE を追加してください。/,
    );
    assert.match(notice.body, /お心当たりが無い場合は、このメールは破棄してください。/);
    assert.doesNotMatch(notice.body, /https?:\/\/|\d{6}/);
    await waitMail((m) => m.to === freeEmail && /認証コード/.test(m.subject), mark);
    assert.equal(mails(mark).filter((m) => m.to === takenEmail).length, 1, "会員のアドレスにはお知らせだけ");
    // コードを間違えたときの応答も同じ。3 回間違えると、どちらもそのコードは使えなくなる（4 回目に知らせる）
    for (let i = 1; i <= 4; i++) {
      const a = await taken.P.post("/signup/verify", { otp: "000000" });
      const b = await free.P.post("/signup/verify", { otp: "000000" });
      assert.deepEqual([a.status, a.location], [b.status, b.location], `${i} 回目`);
      assert.equal(unmask(a.text), unmask(b.text), `${i} 回目の文`);
      assert.match(a.text, i < 4 ? /コードが違います/ : /3回間違えたため/, `${i} 回目`);
    }
    // 再送しても、会員のアドレスにはお知らせだけを送る（確認コードと同じ回数制限に数える）
    const mark2 = log.length;
    rewindThrottle(throttleKey("otp:email:", takenEmail), 600);
    assert.equal((await taken.P.post("/signup/resend")).status, 200);
    const again = await waitMail((m) => m.to === takenEmail, mark2);
    assert.match(again.subject, /会員登録についてのお知らせ/);
    assert.deepEqual(counts(), before, "どちらも会員を作らない");
    // 会員本人の認証コードは、新規登録の側で間違えても使える（作るだけのコードは、ログインのコードとは別に持つ）
    assert.equal((await member.post("/login/email/verify", { otp: memberCode })).location, "/mypage");
    assert.equal(one('SELECT "phoneNumber" FROM "user" WHERE "id" = ?', userId(takenEmail)).phoneNumber !== null, true);
  },
);

await step(
  "LINE の画像を受け取った新規登録では、アイコンも登録すると知らせる。「登録をやめる」なら会員も取り込みも無い",
  async () => {
    const L = new Client(UA.iphone);
    plantSignUp(L, {
      username: "いぬ",
      picture: "https://profile.line-scdn.net/0hE2E",
      account: { providerId: "line", accountId: "U-line-icon" },
    });
    const before = counts();
    const form = await L.get("/signup");
    assert.ok(form.text.includes("<p>LINE のアイコンを使います。ほかの会員に見えます。あとで変更・削除できます。</p>"));
    assert.equal((await L.post("/signup/cancel")).location, "/?done=signup_cancelled");
    assert.deepEqual(counts(), before);
  },
);

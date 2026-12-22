// e2e の項目: 情報漏えいの確認と、メールを送れなかったとき・SMTP。scripts/e2e.mjs が順に読む（準備と共通の部品は harness.mjs・helpers.mjs）
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import { randomUUID } from "node:crypto";
import { ENV_FILE, PERSIST, ageSessions, log, one, q, resetThrottle, restartDev, userId } from "./harness.mjs";
import {
  Client,
  EMAIL,
  NEW_EMAIL,
  OTHER,
  PHONE_A,
  PHONE_A2,
  RESPONSES,
  UA,
  anon,
  codeOf,
  logWithoutMails,
  mails,
  startSmtpServer,
  step,
} from "./helpers.mjs";
import { freshPhones } from "./06-line-signup.mjs";

// ここから最後までは、送信方法や送り先を変えて起動し直すので、最後に置く（送り先は戻さない）

/** メールの送信方法を Mailpit にし、送り先を何も待ち受けていないポートにした設定で起動し直す（ほかの設定・秘密は同じ） */
async function restartUnreachable(name) {
  const env = readFileSync(ENV_FILE, "utf8").replace(/^MAIL_TRANSPORT=.*$/m, "MAIL_TRANSPORT=mailpit");
  const file = join(PERSIST, `${name}.env`);
  // お問い合わせ先も外す（次の step で、無いときに案内を出さないことを確かめる）
  writeFileSync(file, `${env.replace(/^SUPPORT_URL=.*\n/m, "")}MAILPIT_URL=http://127.0.0.1:1\n`);
  await restartDev(file);
  resetThrottle();
}
const ENTERED_EMAIL_FAILED = /コードを送れませんでした。メールアドレスを確かめて、もう一度お試しください。/;
const KNOWN_FAILED = /コードを送れませんでした。時間をおいて、もう一度お試しください。/;
const F_EMAIL = "saburo@example.com";
const F = new Client(UA.iphone); // 電話番号まで登録した会員
const R = new Client(UA.iphone); // メールのコードの入力画面まで進んだ人

// ---------- 情報漏えいの確認（docs/security.md「登録・認証の守り」）----------

await step("パスワードの API は使えず、会員も作られない（パスワードは使わない）", async () => {
  const P = new Client(UA.iphone);
  const before = one('SELECT count(*) AS "n" FROM "user"').n;
  const mark = log.length;
  for (const { path, body } of [
    { path: "/sign-up/email", body: { email: "pw.user@example.com", password: "password-1234", name: "p" } },
    { path: "/sign-in/email", body: { email: NEW_EMAIL, password: "password-1234" } },
    { path: "/request-password-reset", body: { email: NEW_EMAIL, redirectTo: "/" } },
    { path: "/send-verification-email", body: { email: NEW_EMAIL } },
  ]) {
    const r = await P.json(`/api/auth${path}`, body);
    assert.ok(r.status >= 400, `${path}: ${r.status}`);
  }
  assert.equal(one('SELECT count(*) AS "n" FROM "user"').n, before);
  await sleep(300);
  assert.equal(mails(mark).length, 0, "メールを送らない");
});

await step(
  "情報漏えいの確認: 応答の転送先・ヘッダー・Set-Cookie と wrangler のログに、会員のメールアドレス・電話番号・確認コードが出ない",
  async () => {
    // 今の会員の値に加え、途中で変わった値・退会した会員の値も見る（メールを送ったアドレス、e2e で登録した電話番号）
    const secrets = new Set([EMAIL, NEW_EMAIL, PHONE_A.stored, PHONE_A2.stored]);
    for (let i = 0; i < freshPhones; i++) secrets.add(`0702100${String(i).padStart(4, "0")}`);
    for (const m of q('SELECT "email", "phoneNumber" FROM "user"')) {
      if (!m.email.endsWith("@noemail.invalid")) secrets.add(m.email.toLowerCase());
      if (m.phoneNumber) secrets.add(m.phoneNumber);
    }
    for (const m of mails(0)) {
      secrets.add(m.to.toLowerCase());
      const code = m.subject.match(/\d{6}/)?.[0];
      if (code) secrets.add(code);
    }
    assert.ok(
      secrets.size > 30 && RESPONSES.length > 200,
      `確かめる範囲が狭すぎる（${secrets.size}・${RESPONSES.length}）`,
    );
    const decode = (v) => {
      try {
        return decodeURIComponent(v);
      } catch {
        return v;
      }
    };
    const leaks = [];
    for (const r of RESPONSES) {
      // 本人に見せる画面の本文は除き、転送先・ヘッダー（Set-Cookie を含む）を、パーセントエンコードを戻して見る
      const text = decode(r.headers.map(([k, v]) => `${k}: ${v}`).join("\n")).toLowerCase();
      for (const v of secrets) if (text.includes(v)) leaks.push(`${r.method} ${r.path} の応答のヘッダーに ${v}`);
    }
    assert.deepEqual(leaks, []);
    // 確認コードを出す送信方法（console）のメールの行は除く
    const plain = logWithoutMails(0).toLowerCase();
    assert.deepEqual(
      [...secrets].filter((v) => plain.includes(v)),
      [],
      "wrangler のログに出ない",
    );
  },
);

await step(
  "情報漏えいの確認: 会員のいるアドレス・いないアドレスで、メールアドレスでのログインの応答が同じ",
  async () => {
    // LINE の新規登録の応答が同じことは「LINE の新規登録で、ほかの会員のメールアドレスを入力しても…」で確かめている
    resetThrottle();
    const same = (html) =>
      html
        .replace(/<p>[^<]*に6桁のコードを送りました。/, "<p>＊に6桁のコードを送りました。")
        .replace(/data-wait="\d+"/, 'data-wait="N"');
    const member = new Client(UA.iphone);
    const stranger = new Client(UA.iphone);
    // 端末A（NEW_EMAIL）はこの前に退会しているので、残っている会員（OTHER）を使う
    assert.ok(userId(OTHER), "会員のいるアドレス");
    assert.equal(userId("nobody.here@example.com"), undefined, "会員のいないアドレス");
    const pairs = [];
    for (const [client, email] of [
      [member, OTHER],
      [stranger, "nobody.here@example.com"],
    ]) {
      const sent = await client.post("/login/email", { email });
      const page = await client.get("/login/email/code");
      const wrong = await client.post("/login/email/verify", { otp: "000000" });
      pairs.push({ sent, page, wrong });
    }
    const [a, b] = pairs;
    assert.deepEqual([a.sent.status, a.sent.location], [b.sent.status, b.sent.location]);
    assert.equal(same(a.page.text), same(b.page.text));
    assert.deepEqual([a.wrong.status, a.wrong.location], [b.wrong.status, b.wrong.location]);
    assert.equal(same(a.wrong.text), same(b.wrong.text));
  },
);

await step(
  "情報漏えいの確認: 戻り先にほかのサイトを渡しても、そこへは転送しない（オープンリダイレクトを防ぐ）",
  async () => {
    const EVIL = "https://evil.example/steal";
    const P = new Client(UA.iphone);
    for (const body of [
      { provider: "google", callbackURL: EVIL },
      { provider: "google", callbackURL: "/mypage", errorCallbackURL: EVIL },
      { provider: "line", callbackURL: "/mypage", newUserCallbackURL: EVIL },
    ]) {
      const r = await P.json("/api/auth/sign-in/social", body);
      assert.equal(r.status, 403, JSON.stringify(body));
      assert.ok(!r.text.includes("evil.example") || /Invalid/i.test(r.text), "ほかのサイトの URL を返さない");
    }
    const reset = await P.get(`/api/auth/reset-password/some-token?callbackURL=${encodeURIComponent(EVIL)}`);
    assert.ok(!(reset.location ?? "").includes("evil.example"), `転送先: ${reset.location}`);
    assert.equal(reset.status, 403);
  },
);

await step("情報漏えいの確認: HTML と JSON の応答はすべて no-store、Cookie はすべて HttpOnly・SameSite", async () => {
  const problems = [];
  for (const r of RESPONSES) {
    const header = (name) => r.headers.find(([k]) => k === name)?.[1] ?? "";
    if (/text\/html|application\/json/.test(header("content-type")) && !/no-store/.test(header("cache-control"))) {
      problems.push(`${r.method} ${r.path}（${r.status}）に no-store が無い`);
    }
    for (const c of r.setCookie) {
      const name = c.split("=")[0];
      if (!/;\s*HttpOnly/i.test(c)) problems.push(`${r.method} ${r.path} の Cookie ${name} に HttpOnly が無い`);
      if (!/;\s*SameSite=(Lax|Strict)/i.test(c))
        problems.push(`${r.method} ${r.path} の Cookie ${name} に SameSite が無い`);
    }
  }
  assert.deepEqual([...new Set(problems)], []);
});

await step("メールを送れなかったときは画面で知らせる（本人確認と再送では、時間をおいてもらう）", async () => {
  // 起動し直す前に、会員と、コードの入力画面まで進んだ人を作っておく（秘密は同じなので、起動し直してもログインは続く）
  await F.signUpByEmail(F_EMAIL, "鈴木", "三郎", "スズキ", "サブロウ", "090-7777-8888");
  resetThrottle();
  assert.equal((await R.post("/login/email", { email: "goro@example.com" })).location, "/login/email/code");
  await restartUnreachable("mail-unreachable");

  const login = await new Client(UA.iphone).post("/login/email", { email: "shiro@example.com" });
  assert.equal(login.status, 400, `認証コード: ${login.status} ${login.location}`);
  assert.match(login.text, ENTERED_EMAIL_FAILED);

  const change = await F.post("/email/change", { email: "saburo.new@example.com" });
  assert.equal(change.status, 400, `メールアドレスの変更: ${change.status} ${change.location}`);
  assert.match(change.text, ENTERED_EMAIL_FAILED);

  // コードの入力画面からの再送は、一度送れたアドレスなので、時間をおいてもらう
  const resend = await R.post("/login/email/resend");
  assert.equal(resend.status, 400, `再送: ${resend.status} ${resend.location}`);
  assert.match(resend.text, KNOWN_FAILED);

  // 本人確認は登録済みのアドレスに送るので、宛先は直せない。時間をおいてもらう
  ageSessions(userId(F_EMAIL));
  assert.equal((await F.get("/mypage?edit=customer")).location, "/reauth");
  const reauth = await F.post("/reauth/email");
  assert.equal(reauth.status, 400, `本人確認: ${reauth.status} ${reauth.location}`);
  assert.match(reauth.text, KNOWN_FAILED);
});

await step("お問い合わせ先（SUPPORT_URL）が無ければ、お問い合わせの文とリンクを出さない", async () => {
  const page = await anon.get("/help/recovery");
  assert.equal(page.status, 200);
  assert.doesNotMatch(page.text, /お問い合わせ|mailto:/);
  assert.match(page.text, /ほかのログイン方法を登録している方/);
});

await step(
  "メールを SMTP で送る（日本語の件名・本文が読める）。SMTP サーバーにつながらなければ画面で知らせる",
  async () => {
    const password = randomUUID();
    const smtp = await startSmtpServer(password);
    const env = readFileSync(ENV_FILE, "utf8").replace(/^MAIL_TRANSPORT=.*$/m, "MAIL_TRANSPORT=smtp");
    const file = join(PERSIST, "smtp.env");
    writeFileSync(
      file,
      `${env}SMTP_HOST=127.0.0.1\nSMTP_PORT=${smtp.port}\nSMTP_USER=e2e\nSMTP_PASSWORD=${password}\n`,
    );
    await restartDev(file);
    resetThrottle();

    // 登録済みの会員が新しい端末でログインする（認証コードと、新しい端末の通知の 2 通が届く）
    const C = new Client(UA.windows);
    const sent = await C.post("/login/email", { email: F_EMAIL });
    assert.equal(sent.location, "/login/email/code", sent.text);
    const mail = await smtp.wait((m) => m.to === F_EMAIL && /認証コード/.test(m.subject));
    assert.equal(mail.from, "no-reply@example.jp");
    assert.equal(mail.fromName, "会員サービス", "差出人の名前は APP_NAME");
    assert.match(mail.subject, /^【会員サービス】認証コード \d{6}$/);
    assert.match(mail.body, /^認証コードは \d{6} です。\r\n5分以内に画面に入力してください。/);
    const done = await C.post("/login/email/verify", { otp: codeOf(mail) });
    assert.equal(done.location, "/mypage", done.text);
    const notice = await smtp.wait((m) => m.to === F_EMAIL && /新しい端末/.test(m.subject));
    assert.match(notice.body, /ログインがありました/);

    // SMTP サーバーが止まっていれば、送れなかったことを画面で知らせる
    await smtp.close();
    resetThrottle();
    const failed = await new Client(UA.iphone).post("/login/email", { email: "shiro@example.com" });
    assert.equal(failed.status, 400, `認証コード: ${failed.status} ${failed.location}`);
    assert.match(failed.text, ENTERED_EMAIL_FAILED);
    assert.ok(!log.includes(password), "SMTP のパスワードをログに出さない");
  },
);

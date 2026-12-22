// e2e の項目: サービス管理者による会員の利用の停止・再開（10 分以内の本人確認・理由・全端末のログアウト・停止中はログインも
// 新規登録もできない・本人を確かめた後にだけ停止を伝える・通知に理由を入れない・再開で元に戻る・操作の記録）。
// LINE・Google での停止中のログインは、相手の応答を差し替えられる単体テスト（test/auth.test.ts）で確かめる。scripts/e2e.mjs が順に読む
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { B, db, log, one, q, resetThrottle } from "./harness.mjs";
import { enterAdminCode, openPasskeyBrowser, registerAdminPasskey } from "./browser.mjs";
import { Client, UA, codeOf, step, waitMail } from "./helpers.mjs";

const ADMIN = "suspend-admin@example.com";
const JIRO = { id: "jiroMember01", email: "jiro.suspend@example.com", phone: "07098760101" };
const REASON = "通報 5678 乗っ取りの疑い";
const SUSPENDED = /運営が利用を停止しています[^<]*<a href="mailto:support@example\.jp">お問い合わせ<\/a>/;

const now = new Date().toISOString();
db.prepare(
  'INSERT INTO "user" ("id", "name", "email", "emailVerified", "createdAt", "updatedAt", "familyName", "givenName", "familyNameKana", "givenNameKana", "phoneNumber") VALUES (?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?)',
).run(JIRO.id, "山田 次郎", JIRO.email, now, now, "山田", "次郎", "ヤマダ", "ジロウ", JIRO.phone);
db.prepare(
  'INSERT INTO "adminUser" ("id", "name", "email", "emailVerified", "joinedBefore", "inviteExpiresAt", "createdAt", "updatedAt") VALUES (?, ?, ?, 0, 0, ?, ?, ?)',
).run("suspend-admin", ADMIN, ADMIN, new Date(Date.now() + 3600_000).toISOString(), now, now);

const browser = await chromium.launch();
const admin = await openPasskeyBrowser(browser);
await enterAdminCode(admin.page, ADMIN);
await registerAdminPasskey(admin.page);
/** 管理者のログイン状態で、画面のフォームと同じ要求を送る */
const post = async (path, form) => {
  const res = await admin.context.request.post(`${B}${path}`, { form, headers: { origin: B }, maxRedirects: 0 });
  return { status: res.status(), location: res.headers().location ?? null, text: await res.text() };
};
const page = async (path) => (await admin.context.request.get(`${B}${path}`)).text();
const suspended = () => one('SELECT "banned" FROM "user" WHERE "id" = ?', JIRO.id)?.banned;
const sessions = () => q('SELECT 1 FROM "session" WHERE "userId" = ?', JIRO.id).length;

/** メールのコードを確かめるところまで進め、その応答を返す */
async function codeLogin(email, client = new Client(UA.iphone)) {
  resetThrottle();
  const mark = log.length;
  assert.equal((await client.post("/login/email", { email })).location, "/login/email/code");
  const mail = await waitMail((m) => m.to === email && /\d{6}/.test(m.subject), mark);
  return { client, res: await client.post("/login/email/verify", { otp: codeOf(mail) }) };
}

// 会員は、メールのコードでログインし、パスキーも登録しておく（仮想のパスキーを持つブラウザ）
const member = await openPasskeyBrowser(browser);
{
  resetThrottle();
  const mark = log.length;
  await member.page.goto(`${B}/login/email`);
  await member.page.fill("#email", JIRO.email);
  await member.page.click("text=コードを送る");
  await member.page.waitForURL(`${B}/login/email/code`);
  await member.page.fill("#otp", codeOf(await waitMail((m) => m.to === JIRO.email && /\d{6}/.test(m.subject), mark)));
  await member.page.click("text=確認する");
  await member.page.waitForURL(`${B}/mypage`);
  await member.page.goto(`${B}/passkeys/add`);
  await member.page.click("text=この端末に保存する");
  await member.page.waitForURL(`${B}/mypage?done=passkey`);
}
const phone = (await codeLogin(JIRO.email)).client;

await step("停止・再開には、10 分以内の本人確認と理由が要る", async () => {
  const blank = await post(`/admin/members/${JIRO.id}/suspend`, { suspendReason: "" });
  assert.equal(blank.status, 400);
  assert.match(blank.text, /id="suspendReason-error"/);
  db.prepare('UPDATE "adminSession" SET "createdAt" = ?').run(new Date(Date.now() - 3600_000).toISOString());
  const stale = await post(`/admin/members/${JIRO.id}/suspend`, { suspendReason: REASON });
  assert.equal(stale.location, `/admin/login?next=/admin/members/${JIRO.id}`);
  assert.equal(suspended(), 0, "古いログインでは停止しない");
  assert.equal(sessions(), 2);
  db.prepare('UPDATE "adminSession" SET "createdAt" = ?').run(new Date().toISOString());
});

await step(
  "停止すると、会員のログイン中の端末はすべてログアウトし、確認済みのアドレスに理由を入れずに知らせる",
  async () => {
    const mark = log.length;
    const res = await post(`/admin/members/${JIRO.id}/suspend`, { suspendReason: REASON });
    assert.equal(res.location, `/admin/members/${JIRO.id}?done=suspend`);
    assert.equal(suspended(), 1);
    assert.equal(sessions(), 0);
    assert.equal((await phone.get("/api/me")).status, 401, "ログイン中だった端末はログアウトする");
    const notice = await waitMail((m) => m.to === JIRO.email && /利用を停止しました/.test(m.subject), mark);
    assert.doesNotMatch(notice.body, /通報|5678|乗っ取り/, "理由はメールに入れない");
    assert.doesNotMatch(notice.body, /https?:\/\//, "メールにリンクを入れない");
    const detail = await page(`/admin/members/${JIRO.id}`);
    assert.match(detail, /利用停止中/);
    assert.match(detail, /利用を再開する/);
    assert.doesNotMatch(detail, /action="[^"]*\/suspend"/, "停止中は停止のフォームを出さない");
    assert.equal(
      (await post(`/admin/members/${JIRO.id}/suspend`, { suspendReason: REASON })).location,
      `/admin/members/${JIRO.id}?done=failed`,
      "停止中の会員をもう一度停止しても、何もしない",
    );
  },
);

await step(
  "停止中は、メールのコードでもパスキーでもログインできず、本人を確かめた後にだけ停止とお問い合わせ先を伝える",
  async () => {
    const login = await new Client(UA.iphone).post("/login/email", { email: JIRO.email });
    assert.equal(login.location, "/login/email/code", "コードを確かめる前は、停止を知らせない");
    const { client, res } = await codeLogin(JIRO.email);
    assert.equal(res.location, "/?error=BANNED_USER");
    assert.match((await client.get(res.location)).text, SUSPENDED);
    assert.equal((await client.get("/api/me")).status, 401);

    await member.page.goto(`${B}/mypage`);
    await member.page.waitForURL(`${B}/`);
    await member.page.click("text=顔・指紋でログイン");
    await member.page.waitForURL(`${B}/?error=BANNED_USER`);
    assert.match(await member.page.content(), SUSPENDED);
    assert.equal(sessions(), 0, "どの方法でも、ログインの状態を作らない");
    // パスキーの確かめが停止で断られた 403 のほかに、ブラウザのエラー（CSP 違反など）が無い
    assert.deepEqual(
      member.problems.filter((p) => !/status of 403/.test(p)),
      [],
    );
  },
);

await step("停止中の会員のメールアドレスと電話番号では、新しく会員登録できない", async () => {
  const before = one('SELECT count(*) AS "n" FROM "user"').n;
  // メールアドレス: コードを確かめると、新規登録ではなく停止中の会員のログインになる
  const { res } = await codeLogin(JIRO.email);
  assert.equal(res.location, "/?error=BANNED_USER");
  // 電話番号: 別のアドレスで登録を始めても、停止中の会員の番号は受け付けない
  const { client, res: started } = await codeLogin("jiro.another@example.com");
  assert.equal(started.location, "/signup");
  const names = { familyName: "山田", givenName: "次郎", familyNameKana: "ヤマダ", givenNameKana: "ジロウ" };
  const taken = await client.post("/signup", { ...names, phone: JIRO.phone });
  assert.equal(taken.status, 400);
  assert.match(taken.text, /この電話番号は、ほかの会員情報で登録されています/);
  assert.equal(one('SELECT count(*) AS "n" FROM "user"').n, before);
});

await step("再開すると、元のログイン方法と会員情報のまま使え、確認済みのアドレスに知らせる", async () => {
  const mark = log.length;
  const res = await post(`/admin/members/${JIRO.id}/resume`, { suspendReason: "確認済み 5678" });
  assert.equal(res.location, `/admin/members/${JIRO.id}?done=resume`);
  assert.equal(suspended(), 0);
  const notice = await waitMail((m) => m.to === JIRO.email && /利用を再開しました/.test(m.subject), mark);
  assert.doesNotMatch(notice.body, /確認済み 5678/);

  await member.page.goto(`${B}/`);
  await member.page.click("text=顔・指紋でログイン");
  await member.page.waitForURL(`${B}/mypage`);
  const { client, res: back } = await codeLogin(JIRO.email);
  assert.equal(back.location, "/mypage");
  const me = JSON.parse((await client.get("/api/me")).text);
  assert.equal(me.email, JIRO.email);
  assert.equal(me.phoneNumber, JIRO.phone);
  assert.equal(me.familyName, "山田");
});

await step("停止・再開は、操作した管理者・対象の会員・理由とともに操作の記録に残る", async () => {
  const rows = q(
    'SELECT "action", "targetId", "reason" FROM "auditLog" WHERE "action" IN (\'member.suspend\', \'member.resume\') ORDER BY "createdAt"',
  ).map((r) => ({ ...r }));
  assert.deepEqual(rows, [
    { action: "member.suspend", targetId: JIRO.id, reason: REASON },
    { action: "member.resume", targetId: JIRO.id, reason: "確認済み 5678" },
  ]);
  const shown = await page("/admin/log");
  assert.match(shown, /会員の利用を停止/);
  assert.match(shown, /会員の利用を再開/);
  assert.doesNotMatch(shown, /jiro\.suspend@example\.com/);
});

// ここまでの会員（02〜11・16）・管理者（12・13・15・16）・スタッフ（14）の画面での操作を、まとめて確かめる（#378・#379）
await step(
  "画面からの操作は、会員・管理者・スタッフの操作をそれぞれの種類として、対象の種類と端末名つきで記録する",
  async () => {
    const actorOf = (action) =>
      action.startsWith("account.") ? "member" : action.startsWith("staff.") ? "staff" : "admin";
    const targets = {
      account: "member",
      admin: "admin",
      tenant: "tenant",
      member: "member",
      "staff.invite": "invitation",
      "staff.cancel_invite": "invitation",
      "staff.change_role": "staff",
      "staff.remove": "staff",
    };
    const rows = q('SELECT "action", "actorType", "targetType", "device" FROM "auditLog"');
    const actions = new Set(rows.map((r) => r.action));
    for (const action of [
      "admin.invite",
      "tenant.create",
      "staff.invite",
      "staff.change_role",
      "staff.remove",
      "member.suspend",
      "account.sign_in",
    ])
      assert.ok(actions.has(action), `${action} の記録がある`);
    for (const r of rows) {
      assert.equal(r.actorType, actorOf(r.action), r.action);
      assert.equal(r.targetType, targets[r.action] ?? targets[r.action.split(".")[0]], r.action);
      assert.ok(r.device && !/Mozilla/.test(r.device), `${r.action} の端末名`);
    }
  },
);

await browser.close();

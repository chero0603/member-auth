// e2e の項目: サービス管理者の、会員の検索（完全一致・連絡先を伏せる）と、メールアドレスの書き換え・電話番号の解除
// （10 分以内の本人確認・理由・ほかの会員のアドレスは断る・全端末のログアウト・通知・操作の記録）。scripts/e2e.mjs が順に読む
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { B, db, log, one, q, resetThrottle } from "./harness.mjs";
import { enterAdminCode, openPasskeyBrowser, registerAdminPasskey } from "./browser.mjs";
import { Client, HINT, PHONE_ATTRS, UA, assertField, codeOf, step, waitMail } from "./helpers.mjs";

const ADMIN = "member-admin@example.com";
const HANAKO = { id: "hanakoMember01", email: "hanako.support@example.com", phone: "07098760001" };
const KEN = { id: "kenMember02", email: "ken.support@example.com", phone: "07098760002" };
const NEW_EMAIL = "hanako.support.new@example.com";
const REASON = "問い合わせ 1234 本人確認済み";

const now = new Date().toISOString();
for (const m of [HANAKO, KEN])
  db.prepare(
    'INSERT INTO "user" ("id", "name", "email", "emailVerified", "createdAt", "updatedAt", "familyName", "givenName", "familyNameKana", "givenNameKana", "phoneNumber") VALUES (?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?)',
  ).run(m.id, "山田 花子", m.email, now, now, "山田", "花子", "ヤマダ", "ハナコ", m.phone);
db.prepare(
  'INSERT INTO "adminUser" ("id", "name", "email", "emailVerified", "joinedBefore", "inviteExpiresAt", "createdAt", "updatedAt") VALUES (?, ?, ?, 0, 0, ?, ?, ?)',
).run("member-admin", ADMIN, ADMIN, new Date(Date.now() + 3600_000).toISOString(), now, now);

const browser = await chromium.launch();
const admin = await openPasskeyBrowser(browser);
await enterAdminCode(admin.page, ADMIN);
await registerAdminPasskey(admin.page);
/** 管理者のログイン状態で呼ぶ（画面のフォームと同じ要求） */
const get = async (path) => {
  const res = await admin.context.request.get(`${B}${path}`, { maxRedirects: 0 });
  return { status: res.status(), location: res.headers().location ?? null, text: await res.text() };
};
const post = async (path, form) => {
  const res = await admin.context.request.post(`${B}${path}`, { form, headers: { origin: B }, maxRedirects: 0 });
  return { status: res.status(), location: res.headers().location ?? null, text: await res.text() };
};
const emailOf = (id) => one('SELECT "email" FROM "user" WHERE "id" = ?', id)?.email;
const phoneOf = (id) => one('SELECT "phoneNumber" FROM "user" WHERE "id" = ?', id)?.phoneNumber;

/** 会員がメールのコードでログインする */
async function memberLogin(email) {
  resetThrottle();
  const client = new Client(UA.iphone);
  const mark = log.length;
  assert.equal((await client.post("/login/email", { email })).location, "/login/email/code");
  const mail = await waitMail((m) => m.to === email && /\d{6}/.test(m.subject), mark);
  assert.equal((await client.post("/login/email/verify", { otp: codeOf(mail) })).location, "/mypage", email);
  return client;
}

await step(
  "管理者は、メールアドレス・電話番号・会員の ID の完全一致で会員を探せる。一覧では連絡先を伏せる",
  async () => {
    for (const query of [HANAKO.email, HANAKO.email.toUpperCase(), "070-9876-0001", HANAKO.id]) {
      const res = await post("/admin/members", { q: query });
      assert.equal(res.status, 200, query);
      assert.match(res.text, new RegExp(`href="/admin/members/${HANAKO.id}"`), query);
      assert.doesNotMatch(res.text, new RegExp(`href="/admin/members/${KEN.id}"`), query);
      assert.doesNotMatch(res.text, /hanako\.support@example\.com|07098760001/, "一覧でも検索欄でも連絡先を出さない");
      assert.match(res.text, /ha\*+@example\.com/);
      assert.match(res.text, /070\*\*\*\*0001/);
    }
    for (const partial of ["hanako", "example.com", "0709876", HANAKO.id.slice(0, 6)]) {
      const res = await post("/admin/members", { q: partial });
      assert.doesNotMatch(res.text, /href="\/admin\/members\/[^"?]+"/, `部分一致では見つけない: ${partial}`);
    }
  },
);

await step("メールアドレスの書き換えと電話番号の解除には、10 分以内の本人確認と理由が要る", async () => {
  const blank = await post(`/admin/members/${HANAKO.id}/email`, { email: NEW_EMAIL, reason: "" });
  assert.equal(blank.status, 400);
  assert.match(blank.text, /id="reason-error"/);
  assert.match(blank.text, /個人情報/, "理由の欄に、個人情報を書かないよう案内する");
  assert.equal((await post(`/admin/members/${HANAKO.id}/phone/remove`, { phoneReason: "" })).status, 400);
  assert.equal(emailOf(HANAKO.id), HANAKO.email);
  assert.equal(phoneOf(HANAKO.id), HANAKO.phone);

  db.prepare('UPDATE "adminSession" SET "createdAt" = ?').run(new Date(Date.now() - 3600_000).toISOString());
  const stale = await post(`/admin/members/${HANAKO.id}/email`, { email: NEW_EMAIL, reason: REASON });
  assert.equal(stale.location, `/admin/login?next=/admin/members/${HANAKO.id}`);
  assert.equal((await post("/admin/members", { q: HANAKO.id })).location, "/admin/login?next=/admin/members");
  assert.equal(emailOf(HANAKO.id), HANAKO.email);
  db.prepare('UPDATE "adminSession" SET "createdAt" = ?').run(new Date().toISOString());
});

await step("ほかの会員が使っているメールアドレスには書き換えられない", async () => {
  for (const taken of [KEN.email, KEN.email.toUpperCase()]) {
    const res = await post(`/admin/members/${HANAKO.id}/email`, { email: taken, reason: REASON });
    assert.equal(res.status, 400, taken);
    assert.match(res.text, /ほかの会員が使っています/);
  }
  assert.equal(emailOf(HANAKO.id), HANAKO.email);
});

let hanako;
await step(
  "書き換えると、会員のログイン中の端末はすべてログアウトし、新しいアドレスでログインできる。前と新しいアドレスの両方に知らせる",
  async () => {
    hanako = await memberLogin(HANAKO.email);
    const other = await memberLogin(HANAKO.email);
    assert.equal((await hanako.get("/mypage")).status, 200);
    const mark = log.length;
    const res = await post(`/admin/members/${HANAKO.id}/email`, { email: NEW_EMAIL.toUpperCase(), reason: REASON });
    assert.equal(res.location, `/admin/members/${HANAKO.id}?done=email`);
    assert.equal(emailOf(HANAKO.id), NEW_EMAIL);
    for (const client of [hanako, other])
      assert.notEqual((await client.get("/mypage")).status, 200, "ログアウトしている");
    assert.equal(q('SELECT 1 FROM "session" WHERE "userId" = ?', HANAKO.id).length, 0);
    for (const to of [HANAKO.email, NEW_EMAIL]) {
      const mail = await waitMail((m) => m.to === to && /運営がメールアドレスを変更しました/.test(m.subject), mark);
      assert.doesNotMatch(mail.body, /https?:\/\//, "メールにリンクを入れない");
    }
    hanako = await memberLogin(NEW_EMAIL);
    assert.equal((await hanako.get("/mypage")).status, 200);
  },
);

await step("電話番号を外すと、確認済みのアドレスに知らせ、会員に入れ直してもらう", async () => {
  const mark = log.length;
  const res = await post(`/admin/members/${HANAKO.id}/phone/remove`, { phoneReason: REASON });
  assert.equal(res.location, `/admin/members/${HANAKO.id}?done=phone`);
  assert.equal(phoneOf(HANAKO.id), null);
  await waitMail((m) => m.to === NEW_EMAIL && /運営が電話番号の登録を外しました/.test(m.subject), mark);
  // 外したあとにもう一度外そうとしても、何もしない
  assert.equal(
    (await post(`/admin/members/${HANAKO.id}/phone/remove`, { phoneReason: REASON })).location,
    `/admin/members/${HANAKO.id}?done=failed`,
  );
});

await step("会員の詳しい画面でも連絡先は伏せる。管理者のホームから会員の検索へ進める", async () => {
  const page = await get(`/admin/members/${HANAKO.id}`);
  assert.equal(page.status, 200);
  assert.match(page.text, /ha\*+@example\.com/);
  assert.doesNotMatch(page.text, new RegExp(NEW_EMAIL.replaceAll(".", "\\.")), "詳しい画面でも連絡先を伏せる");
  assert.match(page.text, /電話番号は登録されていません/);
  assert.match((await get("/admin")).text, /href="\/admin\/members"/);
  assert.equal((await get("/admin/members/no-such-member")).status, 404);
});

await step(
  "電話番号を外された会員は、マイページを開くと電話番号の登録へ進み、登録するとマイページを使える",
  async () => {
    assert.equal((await hanako.get("/mypage")).location, "/phone/change");
    const form = await hanako.get("/phone/change");
    assertField(form.text, "phone", HINT.phone, PHONE_ATTRS);
    assert.doesNotMatch(form.text, />戻る</);
    assert.equal((await hanako.post("/phone/change", { phone: HANAKO.phone })).location, "/mypage?done=phone");
    assert.equal((await hanako.get("/mypage?done=phone")).status, 200);
    assert.equal(phoneOf(HANAKO.id), HANAKO.phone);
  },
);

await step(
  "操作の記録に、対象の会員の ID と理由・操作した人の種類・端末名が残り、会員で絞り込める。連絡先は残さない",
  async () => {
    const rows = q(
      `SELECT "action", "targetId", "reason", "actorId" FROM "auditLog" WHERE "action" LIKE 'member.%' ORDER BY "createdAt"`,
    );
    assert.deepEqual(
      rows.map((r) => [r.action, r.targetId, r.reason, r.actorId]),
      [
        ["member.change_email", HANAKO.id, REASON, "member-admin"],
        ["member.remove_phone", HANAKO.id, REASON, "member-admin"],
      ],
    );
    const kinds = q(`SELECT "actorType", "targetType", "device" FROM "auditLog" WHERE "action" LIKE 'member.%'`);
    for (const k of kinds) assert.deepEqual([k.actorType, k.targetType], ["admin", "member"]);
    assert.ok(
      kinds.every((k) => k.device && !/Mozilla/.test(k.device)),
      "端末名を残し、User-Agent そのものは残さない",
    );
    const html = (await get("/admin/log")).text;
    assert.match(html, /会員のメールアドレスを変更/);
    assert.match(html, /会員の電話番号を外す/);
    assert.match(html, new RegExp(REASON));
    assert.match(html, new RegExp(`管理者 ${ADMIN}`));
    assert.equal(q('SELECT 1 FROM "auditLog" WHERE "targetId" LIKE ? OR "reason" LIKE ?', "%@%", "%@%").length, 0);
    // 会員の画面から、その会員の記録だけを開ける
    assert.match((await get(`/admin/members/${HANAKO.id}`)).text, new RegExp(`href="/admin/log\\?user=${HANAKO.id}"`));
    const own = (await get(`/admin/log?user=${HANAKO.id}`)).text;
    assert.match(own, /会員の電話番号を外す/);
    assert.equal((await get(`/admin/log?user=${KEN.id}`)).text.includes("会員の電話番号を外す"), false);
  },
);

await browser.close();

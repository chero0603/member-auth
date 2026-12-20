// e2e の項目: 事業者の作成・停止・再開と代表者の招待（管理画面）、スタッフのログイン（メールのコード・パスキー）と参加、
// 会員・管理者・スタッフのログイン状態の分離、操作の記録。scripts/e2e.mjs が順に読む
import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import { chromium } from "playwright";
import { B, db, log, one, q, resetThrottle } from "./harness.mjs";
import { enterAdminCode, openPasskeyBrowser, registerAdminPasskey, staffLogin, staffMail } from "./browser.mjs";
import { Client, OTHER, UA, codeOf, mails, step, waitMail } from "./helpers.mjs";

const ADMIN = "tenant-admin@example.com";
const OWNER = "owner@example.com";
const STAFF = "staff@example.com";
const STRANGER = "stranger@example.com";

const browser = await chromium.launch();
const tenantId = (name) => one('SELECT "id" FROM "tenant" WHERE "name" = ?', name)?.id;
const invitationId = (email, status = "pending") =>
  one('SELECT "id" FROM "tenantInvitation" WHERE "email" = ? AND "status" = ? ORDER BY rowid DESC', email, status)?.id;
/** ブラウザのログイン状態で、画面を通さずに呼ぶ */
const callApi = (context, path) => context.request.get(`${B}${path}`, { maxRedirects: 0 });
const postApi = (context, path) => context.request.post(`${B}${path}`, { headers: { origin: B }, maxRedirects: 0 });

// サービス管理者（パスキーを登録済み）
db.prepare(
  'INSERT INTO "adminUser" ("id", "name", "email", "emailVerified", "joinedBefore", "inviteExpiresAt", "createdAt", "updatedAt") VALUES (?, ?, ?, 0, 0, ?, ?, ?)',
).run(
  "tenant-admin",
  ADMIN,
  ADMIN,
  new Date(Date.now() + 3600_000).toISOString(),
  new Date().toISOString(),
  new Date().toISOString(),
);
const admin = await openPasskeyBrowser(browser);
await enterAdminCode(admin.page, ADMIN);
await registerAdminPasskey(admin.page);

/** 管理画面で事業者を作り、その ID を返す */
async function createTenant(name) {
  await admin.page.goto(`${B}/admin/tenants`);
  await admin.page.fill("#name", name);
  await admin.page.click("button:has-text('作成する')");
  await admin.page.waitForURL(/\/admin\/tenants\/[0-9a-f-]+\?done=created$/);
  return tenantId(name);
}
/** 管理画面で代表者を招待し、招待のメールを返す */
async function inviteOwner(id, email) {
  const mark = log.length;
  await admin.page.goto(`${B}/admin/tenants/${id}`);
  await admin.page.fill("#email", email);
  await admin.page.click("button:has-text('招待する')");
  await admin.page.waitForURL(`${B}/admin/tenants/${id}?done=invited`);
  return waitMail((m) => m.to === email && /事業者の代表者への招待/.test(m.subject), mark);
}

let sakura;
await step("管理者が事業者を作成・一覧できる", async () => {
  sakura = await createTenant("さくらゴルフ");
  assert.ok(sakura);
  await admin.page.goto(`${B}/admin/tenants`);
  assert.match(await admin.page.content(), /さくらゴルフ<\/a><span class="tag">利用中/);
  assert.deepEqual(admin.problems, [], "ブラウザのエラー（CSP 違反を含む）がない");
});

await step("招待も登録もないアドレスでも画面の応答は同じで、コードは送らない", async () => {
  const mail = await inviteOwner(sakura, OWNER);
  assert.match(mail.body, /「さくらゴルフ」の代表者/);
  assert.doesNotMatch(mail.body, /https?:\/\//, "メールにリンクは入れない");
  assert.match(await admin.page.content(), new RegExp(`${B}/staff/login`), "事業者の画面のアドレスは管理画面に出す");
  const replies = [];
  for (const email of [OWNER, STRANGER]) {
    resetThrottle();
    const mark = log.length;
    const client = new Client(UA.windows);
    const sent = await client.post("/staff/login", { email });
    const page = await client.get("/staff/login/code");
    const wrong = [];
    for (let i = 0; i < 4; i++) {
      const res = await client.post("/staff/login/verify", { otp: "000000" });
      wrong.push([res.status, res.text.match(/id="otp-error">([^<]*)</)?.[1]]);
    }
    await sleep(500);
    replies.push({ sent: [sent.status, sent.location], page: page.status, wrong });
    assert.equal(mails(mark).filter((m) => m.to === email).length, email === OWNER ? 1 : 0, email);
  }
  assert.deepEqual(replies[0], replies[1]);
  assert.match(replies[0].wrong[3][1], /3回間違えた/);
  assert.equal(one('SELECT 1 AS "x" FROM "staffUser" WHERE "email" = ?', STRANGER), undefined);
});

const owner = await openPasskeyBrowser(browser);
await step("招待された人は、メールのコードでログインして参加でき、パスキーも登録して使える", async () => {
  const { page, problems } = owner;
  resetThrottle();
  const mark = log.length;
  await page.goto(`${B}/staff/login`);
  await page.fill("#email", OWNER);
  await page.click("text=コードを送る");
  await page.waitForURL(`${B}/staff/login/code`);
  await page.fill("#otp", codeOf(await staffMail(OWNER, mark)));
  await page.click("text=確認する");
  await page.waitForURL(`${B}/staff`);
  await page.click("button:has-text('参加する')");
  await page.waitForURL(`${B}/staff?done=joined`);
  await page.click("text=さくらゴルフ");
  await page.waitForURL(`${B}/staff/t/${sakura}`);
  assert.match(await page.content(), /あなたの役割: 代表者/);

  await page.goto(`${B}/staff/passkey`);
  await page.click("text=パスキーを登録する");
  await page.waitForURL(`${B}/staff?done=passkey`);
  await page.click("text=ログアウト");
  await page.waitForURL(`${B}/staff/login`);
  await page.click("text=パスキーでログインする");
  await page.waitForURL(`${B}/staff`);
  assert.match(await page.content(), new RegExp(`${OWNER} でログイン`));
  assert.deepEqual(problems, [], "ブラウザのエラー（CSP 違反を含む）がない");

  await admin.page.goto(`${B}/admin/tenants/${sakura}`);
  const html = await admin.page.content();
  assert.match(html, new RegExp(`${OWNER}<span class="tag">代表者`));
  assert.match(html, /参加済み/);

  // スタッフが送った担当者の招待も、役割を付けて「招待」に並ぶ（代表者の招待と取り違えない）
  const at = new Date().toISOString();
  db.prepare(
    'INSERT INTO "tenantInvitation" ("id", "organizationId", "email", "role", "status", "expiresAt", "createdAt") VALUES (?, ?, ?, ?, ?, ?, ?)',
  ).run(
    "sakura-member-invite",
    sakura,
    "sakura-member@example.com",
    "member",
    "pending",
    new Date(Date.now() + 86400000).toISOString(),
    at,
  );
  await admin.page.reload();
  const listed = await admin.page.content();
  assert.match(listed, /<h2>招待<\/h2>/);
  assert.match(listed, /sakura-member@example.com<span class="tag">担当者<\/span><span class="tag">参加待ち/);
  assert.match(listed, new RegExp(`${OWNER}<span class="tag">代表者</span><span class="tag">参加済み`));
  db.prepare('DELETE FROM "tenantInvitation" WHERE "id" = ?').run("sakura-member-invite");
});

await step("招待は、使用済み・別のアドレス・取り消し後・7 日を過ぎたあとでは使えない", async () => {
  const used = invitationId(OWNER, "accepted");
  assert.equal(
    (await postApi(owner.context, `/staff/invitations/${used}/accept`)).headers()["location"],
    "/staff?done=failed",
  );

  await inviteOwner(sakura, STAFF);
  const forStaff = invitationId(STAFF);
  assert.equal(
    (await postApi(owner.context, `/staff/invitations/${forStaff}/accept`)).headers()["location"],
    "/staff?done=failed",
    "別のアドレス",
  );
  const staff = new Client(UA.iphone);
  await staffLogin(staff, STAFF);
  await admin.page.goto(`${B}/admin/tenants/${sakura}`);
  await admin.page.locator("li", { hasText: STAFF }).locator("button:has-text('招待を取り消す')").click();
  await admin.page.waitForURL(`${B}/admin/tenants/${sakura}?done=cancelled`);
  assert.equal(
    (await staff.post(`/staff/invitations/${forStaff}/accept`)).location,
    "/staff?done=failed",
    "取り消し後",
  );

  await inviteOwner(sakura, STAFF);
  db.prepare('UPDATE "tenantInvitation" SET "expiresAt" = ? WHERE "id" = ?').run(
    new Date(Date.now() - 1000).toISOString(),
    invitationId(STAFF),
  );
  assert.equal(
    (await staff.post(`/staff/invitations/${invitationId(STAFF)}/accept`)).location,
    "/staff?done=failed",
    "期限切れ",
  );
  assert.doesNotMatch((await staff.get("/staff")).text, /参加する/, "使えない招待は出さない");
  await admin.page.goto(`${B}/admin/tenants/${sakura}`);
  assert.match(await admin.page.content(), /期限切れ/);
  assert.equal(q('SELECT 1 FROM "tenantMember" WHERE "organizationId" = ?', sakura).length, 1);
});

await step(
  "会員・管理者の Cookie では事業者の画面を開けず、スタッフの Cookie では管理画面とマイページを開けない",
  async () => {
    const member = new Client(UA.iphone);
    await member.loginByEmail(OTHER);
    assert.equal((await member.get("/staff")).location, "/staff/login?next=/staff");
    const token = member.cookies.get("better-auth.session_token");
    assert.ok(token);
    member.cookies.set("staff.session_token", token);
    assert.equal((await member.get("/staff")).location, "/staff/login?next=/staff", "名前を付け替えても通らない");
    assert.equal((await callApi(admin.context, "/staff")).headers()["location"], "/staff/login?next=/staff");
    assert.equal((await callApi(owner.context, "/admin")).headers()["location"], "/admin/login?next=/admin");
    assert.equal((await callApi(owner.context, "/mypage")).headers()["location"], "/");
    assert.equal(
      (await callApi(owner.context, "/staff/api/auth/get-session")).status(),
      404,
      "使わない API は開かない",
    );
  },
);

await step(
  "停止した事業者の画面は、ログイン中のスタッフもすぐ使えず、招待でも参加できない。ほかの所属先は使える",
  async () => {
    const midori = await createTenant("みどりテニス");
    await inviteOwner(midori, OWNER);
    await owner.page.goto(`${B}/staff`);
    await owner.page.click("button:has-text('参加する')");
    await owner.page.waitForURL(`${B}/staff?done=joined`);
    await inviteOwner(sakura, STAFF);

    await admin.page.goto(`${B}/admin/tenants/${sakura}`);
    await admin.page.click("button:has-text('停止する')");
    await admin.page.waitForURL(`${B}/admin/tenants/${sakura}?done=disabled`);
    assert.equal((await callApi(owner.context, `/staff/t/${sakura}`)).status(), 404);
    assert.equal((await callApi(owner.context, `/staff/t/${midori}`)).status(), 200);
    const staff = new Client(UA.iphone);
    await staffLogin(staff, STAFF);
    assert.equal((await staff.post(`/staff/invitations/${invitationId(STAFF)}/accept`)).location, "/staff?done=failed");

    await admin.page.click("button:has-text('再開する')");
    await admin.page.waitForURL(`${B}/admin/tenants/${sakura}?done=enabled`);
    assert.equal((await callApi(owner.context, `/staff/t/${sakura}`)).status(), 200);
  },
);

await step("事業者の作成・招待・招待の取り消し・停止・再開が、操作の記録に残る", async () => {
  const actions = q(
    'SELECT DISTINCT "action" FROM "auditLog" WHERE "targetId" = ? AND "actorId" = ? ORDER BY "action"',
    sakura,
    "tenant-admin",
  ).map((r) => r.action);
  assert.deepEqual(actions, [
    "tenant.cancel_invite",
    "tenant.create",
    "tenant.disable",
    "tenant.enable",
    "tenant.invite",
  ]);
  await admin.page.goto(`${B}/admin/log`);
  const html = await admin.page.content();
  for (const label of [
    "事業者を作成",
    "事業者の代表者を招待",
    "事業者の招待を取り消し",
    "事業者を停止",
    "事業者を再開",
  ])
    assert.match(html, new RegExp(label));
  assert.equal(q('SELECT 1 FROM "auditLog" WHERE "targetId" LIKE ?', "%@%").length, 0, "アドレスは残さない");
});

await browser.close();

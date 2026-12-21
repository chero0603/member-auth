// e2e の項目: 事業者の中でのスタッフの管理（招待・取り消し・役割の変更・解除）と役割ごとの可否、最後の代表者、
// ほかの事業者への書き換え、複数の事業者の切り替え、操作の記録。scripts/e2e.mjs が順に読む
import assert from "node:assert/strict";
import { db, log, one, q } from "./harness.mjs";
import { staffLogin } from "./browser.mjs";
import { Client, UA, step, waitMail } from "./helpers.mjs";

const OWNER = "umi-owner@example.com";
const ADMIN = "umi-admin@example.com";
const MEMBER = "umi-member@example.com";
const NEWCOMER = "umi-new@example.com";
const YAMA_OWNER = "yama-owner@example.com";

// 事業者「うみ」（代表者・管理者・担当者）と「やま」（代表者と、うみの担当者）
const iso = new Date().toISOString();
/** 所属の ID（アドレスを含めない） */
const memberId = (tenant, email) => `${tenant}-${email.split("@")[0]}`;
const staffId = (email) => one('SELECT "id" FROM "staffUser" WHERE "email" = ?', email)?.id;
for (const [id, name] of [
  ["umi", "うみ"],
  ["yama", "やま"],
])
  db.prepare('INSERT INTO "tenant" ("id", "name", "slug", "createdAt") VALUES (?, ?, ?, ?)').run(id, name, id, iso);
for (const email of [OWNER, ADMIN, MEMBER, YAMA_OWNER])
  db.prepare(
    'INSERT INTO "staffUser" ("id", "name", "email", "emailVerified", "createdAt", "updatedAt") VALUES (?, ?, ?, 1, ?, ?)',
  ).run(email.split("@")[0], "", email, iso, iso);
const join = (tenant, email, role) =>
  db
    .prepare(
      'INSERT INTO "tenantMember" ("id", "organizationId", "userId", "role", "createdAt") VALUES (?, ?, ?, ?, ?)',
    )
    .run(memberId(tenant, email), tenant, staffId(email), role, iso);
join("umi", OWNER, "owner");
join("umi", ADMIN, "admin");
join("umi", MEMBER, "member");
join("yama", YAMA_OWNER, "owner");
join("yama", MEMBER, "member");

const roleOf = (tenant, email) =>
  one('SELECT "role" FROM "tenantMember" WHERE "organizationId" = ? AND "userId" = ?', tenant, staffId(email))?.role;
const pending = (email) =>
  one('SELECT "id" FROM "tenantInvitation" WHERE "email" = ? AND "status" = ? ORDER BY rowid DESC', email, "pending")
    ?.id;
/** スタッフの画面での操作。転送先の done の値を返す */
const act = async (client, path, form = {}) => (await client.post(`/staff/t${path}`, form)).location?.split("done=")[1];

const owner = new Client(UA.windows);
const admin = new Client(UA.windows);
const member = new Client(UA.iphone);
await staffLogin(owner, OWNER);
await staffLogin(admin, ADMIN);
await staffLogin(member, MEMBER);

await step("代表者と管理者は、スタッフの一覧・招待・招待の取り消し・役割の変更・解除ができる", async () => {
  const page = (await admin.get("/staff/t/umi")).text;
  for (const email of [OWNER, ADMIN, MEMBER]) assert.match(page, new RegExp(email));
  const mark = log.length;
  assert.equal(await act(admin, "/umi/invite", { email: NEWCOMER, role: "member" }), "invited");
  const mail = await waitMail((m) => m.to === NEWCOMER && /事業者の担当者への招待/.test(m.subject), mark);
  assert.match(mail.body, /「うみ」の担当者/);
  assert.equal(await act(owner, `/umi/invitations/${pending(NEWCOMER)}/cancel`), "cancelled");
  assert.equal(pending(NEWCOMER), undefined);

  assert.equal(await act(admin, `/umi/members/${memberId("umi", MEMBER)}/role`, { role: "admin" }), "changed");
  assert.equal(roleOf("umi", MEMBER), "admin");
  assert.equal(await act(owner, `/umi/members/${memberId("umi", MEMBER)}/role`, { role: "member" }), "changed");
  assert.equal(roleOf("umi", MEMBER), "member");

  assert.equal(await act(admin, "/umi/invite", { email: NEWCOMER, role: "admin" }), "invited");
  const newcomer = new Client(UA.iphone);
  await staffLogin(newcomer, NEWCOMER);
  assert.equal((await newcomer.post(`/staff/invitations/${pending(NEWCOMER)}/accept`)).location, "/staff?done=joined");
  assert.equal(roleOf("umi", NEWCOMER), "admin");
  assert.equal((await newcomer.get("/staff/t/umi")).status, 200);

  const id = one('SELECT "id" FROM "tenantMember" WHERE "userId" = ?', staffId(NEWCOMER)).id;
  assert.equal(await act(admin, `/umi/members/${id}/remove`), "removed");
  assert.equal(roleOf("umi", NEWCOMER), undefined);
  // 解除されたスタッフは、ログイン中でもすぐ使えない
  assert.equal((await newcomer.get("/staff/t/umi")).status, 404);
});

await step("担当者は、スタッフの招待・取り消し・役割の変更・解除ができない", async () => {
  const page = (await member.get("/staff/t/umi")).text;
  assert.doesNotMatch(page, /招待する|解除する|変更する/);
  assert.equal(await act(member, "/umi/invite", { email: NEWCOMER, role: "member" }), "failed");
  assert.equal(pending(NEWCOMER), undefined);
  assert.equal(await act(admin, "/umi/invite", { email: NEWCOMER, role: "member" }), "invited");
  assert.equal(await act(member, `/umi/invitations/${pending(NEWCOMER)}/cancel`), "failed");
  assert.ok(pending(NEWCOMER));
  assert.equal(await act(member, `/umi/members/${memberId("umi", ADMIN)}/role`, { role: "member" }), "failed");
  assert.equal(await act(member, `/umi/members/${memberId("umi", ADMIN)}/remove`), "failed");
  assert.equal(roleOf("umi", ADMIN), "admin");
});

await step("管理者は、代表者の変更・解除も、誰かを代表者にすることもできない", async () => {
  const page = (await admin.get("/staff/t/umi")).text;
  assert.doesNotMatch(page, /<option value="owner">/, "代表者を選べない");
  assert.equal(await act(admin, `/umi/members/${memberId("umi", OWNER)}/role`, { role: "admin" }), "failed");
  assert.equal(await act(admin, `/umi/members/${memberId("umi", OWNER)}/remove`), "failed");
  assert.equal(await act(admin, `/umi/members/${memberId("umi", MEMBER)}/role`, { role: "owner" }), "failed");
  assert.equal(await act(admin, "/umi/invite", { email: "umi-boss@example.com", role: "owner" }), "failed");
  assert.equal(pending("umi-boss@example.com"), undefined);
  assert.deepEqual([roleOf("umi", OWNER), roleOf("umi", MEMBER)], ["owner", "member"]);
  // 代表者として招待中の人を招待し直して、代表者の招待を取り消すこともできない
  assert.equal(await act(owner, "/umi/invite", { email: "umi-boss@example.com", role: "owner" }), "invited");
  const boss = pending("umi-boss@example.com");
  const retry = await admin.post("/staff/t/umi/invite", { email: "umi-boss@example.com", role: "member" });
  assert.equal(retry.status, 400);
  assert.match(retry.text, /先に招待を取り消してから/);
  assert.equal(pending("umi-boss@example.com"), boss);
  assert.equal(one('SELECT "role" FROM "tenantInvitation" WHERE "id" = ?', boss).role, "owner");
});

await step("最後の代表者は、解除も役割の変更もできない", async () => {
  assert.equal(await act(owner, `/umi/members/${memberId("umi", OWNER)}/role`, { role: "admin" }), "failed");
  assert.equal(await act(owner, `/umi/members/${memberId("umi", OWNER)}/remove`), "failed");
  assert.equal(roleOf("umi", OWNER), "owner");
  // ほかに代表者がいれば、変えられる
  assert.equal(await act(owner, `/umi/members/${memberId("umi", ADMIN)}/role`, { role: "owner" }), "changed");
  assert.equal(await act(owner, `/umi/members/${memberId("umi", OWNER)}/role`, { role: "admin" }), "changed");
  assert.equal(await act(admin, `/umi/members/${memberId("umi", OWNER)}/role`, { role: "owner" }), "changed");
  assert.equal(await act(owner, `/umi/members/${memberId("umi", ADMIN)}/role`, { role: "admin" }), "changed");
  assert.deepEqual([roleOf("umi", OWNER), roleOf("umi", ADMIN)], ["owner", "admin"]);
});

await step("URL や ID を書き換えても、ほかの事業者の情報は見えず、変更もできない", async () => {
  const other = await admin.get("/staff/t/yama");
  assert.equal(other.status, 404);
  assert.doesNotMatch(other.text, new RegExp(YAMA_OWNER));
  assert.equal((await admin.post(`/staff/t/yama/members/${memberId("yama", MEMBER)}/remove`)).status, 404);
  assert.equal(await act(admin, `/umi/members/${memberId("yama", MEMBER)}/remove`), "failed");
  assert.equal(await act(admin, `/umi/members/${memberId("yama", MEMBER)}/role`, { role: "admin" }), "failed");
  assert.equal(roleOf("yama", MEMBER), "member");
  const yama = new Client(UA.windows);
  await staffLogin(yama, YAMA_OWNER);
  assert.equal(await act(yama, "/yama/invite", { email: "yama-new@example.com", role: "member" }), "invited");
  const invitation = pending("yama-new@example.com");
  assert.equal(await act(admin, `/umi/invitations/${invitation}/cancel`), "failed");
  assert.equal(pending("yama-new@example.com"), invitation);
});

await step("複数の事業者に所属する人は、使う事業者を切り替えられる", async () => {
  const home = (await member.get("/staff")).text;
  assert.match(home, /href="\/staff\/t\/umi">うみ/);
  assert.match(home, /href="\/staff\/t\/yama">やま/);
  for (const id of ["umi", "yama"]) {
    const page = await member.get(`/staff/t/${id}`);
    assert.equal(page.status, 200);
    assert.match(page.text, /あなたの役割: 担当者/);
    assert.match(page.text, /href="\/staff">ほかの事業者に切り替える/);
  }
});

await step("招待・招待の取り消し・役割の変更・解除が、操作した人と一緒に操作の記録に残る", async () => {
  const rows = q(
    `SELECT DISTINCT "actorId", "action" FROM "auditLog" WHERE "action" LIKE 'staff.%' ORDER BY "actorId", "action"`,
  ).map((r) => `${r.actorId} ${r.action}`);
  for (const row of [
    `${staffId(ADMIN)} staff.invite`,
    `${staffId(OWNER)} staff.cancel_invite`,
    `${staffId(ADMIN)} staff.change_role`,
    `${staffId(ADMIN)} staff.remove`,
  ])
    assert.ok(rows.includes(row), row);
  assert.equal(q('SELECT 1 FROM "auditLog" WHERE "actorId" = ?', staffId(MEMBER)).length, 0, "断った操作は記録しない");
  assert.equal(q('SELECT 1 FROM "auditLog" WHERE "targetId" LIKE ?', "%@%").length, 0, "アドレスは残さない");
});

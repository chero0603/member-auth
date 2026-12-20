// e2e の項目: サービス管理者のログイン（メールのコードとパスキー）、招待・停止・パスキーのやり直し、操作の記録。scripts/e2e.mjs が順に読む
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { chromium } from "playwright";
import { B, db, log, one, q, resetThrottle } from "./harness.mjs";
import { Client, EMAIL, OTHER, UA, codeOf, mails, step, waitMail } from "./helpers.mjs";

const FIRST = "admin1@example.com";
const SECOND = "admin2@example.com";
const THIRD = "admin3@example.com";

/** docs/production.md の見出しの下にある SQL を、書いてあるとおりに流す（手順の SQL が動くことも確かめる） */
function runDocumentedSql(heading, email) {
  const section = readFileSync("docs/production.md", "utf8").split(`### ${heading}\n`)[1].split("\n### ")[0];
  const sql = section.match(/--command "([^"]+)"/)[1];
  db.exec(sql.replaceAll("<メールアドレス>", email));
}
const adminId = (email) => one('SELECT "id" FROM "adminUser" WHERE "email" = ?', email)?.id;
const adminMail = (email, mark) => waitMail((m) => m.to === email && /管理画面】認証コード/.test(m.subject), mark);

const browser = await chromium.launch();
/** 仮想のパスキーを持つブラウザ */
async function openBrowser() {
  const context = await browser.newContext({ locale: "ja-JP" });
  const page = await context.newPage();
  const problems = [];
  page.on("console", (m) => m.type() === "error" && problems.push(m.text()));
  page.on("pageerror", (e) => problems.push(String(e)));
  const cdp = await context.newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: {
      protocol: "ctap2",
      transport: "internal",
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });
  return { context, page, problems };
}
/** メールのコードまで済ませて、パスキーの画面を開く */
async function enterCode(page, email) {
  resetThrottle();
  const mark = log.length;
  await page.goto(`${B}/admin/login`);
  await page.fill("#email", email);
  await page.click("text=コードを送る");
  await page.waitForURL(`${B}/admin/login/code`);
  await page.fill("#otp", codeOf(await adminMail(email, mark)));
  await page.click("text=確認する");
  await page.waitForURL(`${B}/admin/passkey`);
}
async function registerPasskey(page) {
  await page.click("text=パスキーを登録する");
  await page.click("text=パスキーで確認する");
  await page.waitForURL(`${B}/admin`);
}
/** どのログインも、確認から 1 時間たったことにする */
const ageSessions = () =>
  db.prepare('UPDATE "adminSession" SET "createdAt" = ?').run(new Date(Date.now() - 3600_000).toISOString());
/** 10 分を過ぎた確認を、パスキーでやり直して管理者の一覧に戻る */
async function confirmAgain(page) {
  await page.goto(`${B}/admin/admins`);
  await page.click("text=パスキーで確認する");
  await page.waitForURL(`${B}/admin/admins`);
}
const rowOf = (page, email) => page.locator("li", { hasText: email });
const invite = async (page, email) => {
  await page.goto(`${B}/admin/admins`);
  await page.fill("#email", email);
  await page.click("button:has-text('招待する')");
};
/** ブラウザのログイン状態で、画面を通さずに呼ぶ */
const callApi = (context, path) => context.request.get(`${B}${path}`, { maxRedirects: 0 });

const main = await openBrowser();
const two = await openBrowser();

await step("招待されていないアドレスでも応答は同じで、コードは送らない", async () => {
  runDocumentedSql("最初のサービス管理者を招待するとき", FIRST);
  const replies = [];
  for (const email of [FIRST, EMAIL]) {
    resetThrottle();
    const mark = log.length;
    const client = new Client(UA.windows);
    const sent = await client.post("/admin/login", { email });
    const page = await client.get("/admin/login/code");
    const wrong = [];
    for (let i = 0; i < 4; i++) {
      const res = await client.post("/admin/login/verify", { otp: "000000" });
      wrong.push([res.status, res.text.match(/id="otp-error">([^<]*)</)?.[1]]);
    }
    await sleep(500);
    replies.push({ sent: [sent.status, sent.location], page: page.status, wrong });
    assert.equal(mails(mark).filter((m) => m.to === email).length, email === FIRST ? 1 : 0, email);
  }
  assert.deepEqual(replies[0], replies[1]);
  assert.match(replies[0].wrong[3][1], /3回間違えた/);
});

await step("招待された人は、パスキーを登録して確かめるまで、管理の操作ができない", async () => {
  const { context, page, problems } = main;
  await enterCode(page, FIRST);
  for (const path of ["/admin", "/admin/admins", "/admin/log"])
    assert.match((await callApi(context, path)).headers()["location"], /^\/admin\/passkey/, path);
  await registerPasskey(page);
  assert.match(await page.content(), new RegExp(`${FIRST} でログイン`));
  assert.deepEqual(problems, [], "ブラウザのエラー（CSP 違反を含む）がない");
  assert.equal(q('SELECT 1 FROM "adminSession"').length, 1, "コードだけのセッションは残らない");
});

await step("パスキーの登録後は、メールのコードだけでは入れず、新しいパスキーも足せない", async () => {
  const thief = await openBrowser();
  await enterCode(thief.page, FIRST);
  assert.equal(await thief.page.locator("text=パスキーを登録する").count(), 0);
  assert.equal((await callApi(thief.context, "/admin")).headers()["location"], "/admin/passkey?next=/admin");
  const options = await callApi(thief.context, "/admin/api/auth/passkey/generate-register-options");
  assert.equal(options.status(), 403);
  const closed = await callApi(thief.context, "/admin/api/auth/get-session");
  assert.equal(closed.status(), 404, "使わない API は開かない");
  await thief.context.close();
});

await step("会員と管理者のログイン状態は、互いに使えない", async () => {
  const member = new Client(UA.iphone);
  await member.loginByEmail(OTHER);
  assert.equal((await member.get("/admin")).location, "/admin/login");
  assert.equal((await callApi(main.context, "/mypage")).headers()["location"], "/");
  // 会員の Cookie を管理者の名前に付け替えても通らない
  const token = member.cookies.get("better-auth.session_token");
  assert.ok(token);
  member.cookies.set("admin.session_token", token);
  assert.equal((await member.get("/admin")).location, "/admin/login");
});

await step("管理者の操作には、10 分以内のパスキーでの確認が要る", async () => {
  const { page } = main;
  ageSessions();
  assert.equal((await callApi(main.context, "/admin")).status(), 200);
  const post = await main.context.request.post(`${B}/admin/admins/invite`, {
    form: { email: SECOND },
    headers: { origin: B },
    maxRedirects: 0,
  });
  assert.equal(post.headers()["location"], "/admin/passkey?next=/admin/admins");
  assert.equal(adminId(SECOND), undefined);
  await confirmAgain(page);
});

await step("管理者を招待でき、期限切れ・取り消し済みの招待は使えない", async () => {
  const { page } = main;
  const mark = log.length;
  await invite(page, THIRD);
  await page.waitForURL(`${B}/admin/admins?done=invited`);
  const mail = await waitMail((m) => m.to === THIRD && /管理者への招待/.test(m.subject), mark);
  assert.doesNotMatch(mail.body, /https?:\/\//);

  /** コードを頼んでも届かない */
  const refused = async (why) => {
    resetThrottle();
    const since = log.length;
    const client = new Client(UA.windows);
    assert.equal((await client.post("/admin/login", { email: THIRD })).location, "/admin/login/code");
    await sleep(500);
    assert.equal(mails(since).filter((m) => m.to === THIRD).length, 0, why);
  };
  db.prepare('UPDATE "adminUser" SET "inviteExpiresAt" = ? WHERE "email" = ?').run(
    new Date(Date.now() - 1000).toISOString(),
    THIRD,
  );
  await refused("期限切れ");
  await page.goto(`${B}/admin/admins`);
  await rowOf(page, THIRD).locator("text=招待を取り消す").click();
  await page.waitForURL(`${B}/admin/admins?done=cancelled`);
  assert.equal(adminId(THIRD), undefined);
  await refused("取り消し済み");
});

await step("パスキーのやり直しで、失くした管理者が登録し直せる", async () => {
  await invite(main.page, SECOND);
  await main.page.waitForURL(`${B}/admin/admins?done=invited`);
  await enterCode(two.page, SECOND);
  await registerPasskey(two.page);

  await main.page.goto(`${B}/admin/admins`);
  assert.equal(await rowOf(main.page, FIRST).locator("text=パスキーをやり直す").count(), 0, "自分には出さない");
  await rowOf(main.page, SECOND).locator("text=パスキーをやり直す").click();
  await main.page.waitForURL(`${B}/admin/admins?done=reset`);
  assert.equal((await callApi(two.context, "/admin")).headers()["location"], "/admin/login", "ログアウトする");
  // コードの入力から 10 分を過ぎたら、ログインからやり直すよう案内する
  await enterCode(two.page, SECOND);
  ageSessions();
  await two.page.click("text=パスキーを登録する");
  await two.page.waitForSelector(".passkey-status:has-text('最初からログインし直してください')");
  await two.page.click("button:has-text('ログアウト')");
  await two.page.waitForURL(`${B}/admin/login`);
  await enterCode(two.page, SECOND);
  await registerPasskey(two.page);
  await confirmAgain(main.page);
});

await step("停止・パスキーのやり直し・招待の取り消しにも、10 分以内のパスキーでの確認が要る", async () => {
  await invite(main.page, THIRD);
  await main.page.waitForURL(`${B}/admin/admins?done=invited`);
  const state = () => [
    q('SELECT "id", "disabledAt" FROM "adminUser" ORDER BY "id"'),
    q('SELECT "id" FROM "adminPasskey" ORDER BY "id"'),
    q('SELECT "id" FROM "auditLog" ORDER BY "id"'),
  ];
  ageSessions();
  const before = state();
  for (const [email, operation] of [
    [SECOND, "disable"],
    [SECOND, "reset-passkey"],
    [THIRD, "cancel"],
  ]) {
    const post = await main.context.request.post(`${B}/admin/admins/${adminId(email)}/${operation}`, {
      headers: { origin: B },
      maxRedirects: 0,
    });
    assert.equal(post.headers()["location"], "/admin/passkey?next=/admin/admins", operation);
  }
  assert.deepEqual(state(), before);
  await confirmAgain(main.page);
  await rowOf(main.page, THIRD).locator("text=招待を取り消す").click();
  await main.page.waitForURL(`${B}/admin/admins?done=cancelled`);
});

await step("コードで確かめた本人と違う管理者のパスキーでは、確認が通らない", async () => {
  // 2 人目の端末（2 人目のパスキーがある）で、1 人目のコードを入れ、サーバーが求めるパスキーの指定を外して確認する
  const { context, page } = two;
  await enterCode(page, FIRST);
  await page.route("**/passkey/generate-authenticate-options", async (route) => {
    const response = await route.fetch();
    const { allowCredentials, ...options } = await response.json();
    assert.equal(allowCredentials.length, 1);
    await route.fulfill({ response, json: options });
  });
  const verified = page.waitForResponse("**/passkey/verify-authentication");
  await page.click("text=パスキーで確認する");
  assert.equal((await verified).status(), 401);
  assert.equal((await callApi(context, "/admin")).headers()["location"], "/admin/passkey?next=/admin");
  await page.unroute("**/passkey/generate-authenticate-options");
  await enterCode(page, SECOND);
  await page.click("text=パスキーで確認する");
  await page.waitForURL(`${B}/admin`);
});

await step("停止するとログイン中でもすぐ使えず、コードも届かない。最後の管理者は停止できない", async () => {
  const { page } = main;
  await page.goto(`${B}/admin/admins`);
  await rowOf(page, SECOND).locator("text=停止する").click();
  await page.waitForURL(`${B}/admin/admins?done=disabled`);
  assert.equal((await callApi(two.context, "/admin")).headers()["location"], "/admin/login");
  resetThrottle();
  const mark = log.length;
  await new Client(UA.windows).post("/admin/login", { email: SECOND });
  await sleep(500);
  assert.equal(mails(mark).length, 0);

  await rowOf(page, FIRST).locator("text=停止する").click();
  await page.waitForURL(`${B}/admin/admins?done=failed`);
  assert.equal((await callApi(main.context, "/admin")).status(), 200);
});

await step("操作の記録に、誰が・何を・対象の ID が残り、対象のアドレスは残らない", async () => {
  const { page } = main;
  await page.goto(`${B}/admin/log`);
  const entries = await page.locator(".rows li").allTextContents();
  const labels = [
    "管理者を停止",
    "管理者の招待を取り消し",
    "管理者を招待",
    "管理者のパスキーをやり直し",
    "管理者を招待",
    "管理者の招待を取り消し",
    "管理者を招待",
  ];
  assert.equal(entries.length, labels.length);
  labels.forEach((label, i) => assert.ok(entries[i].startsWith(label) && entries[i].includes(FIRST), entries[i]));
  assert.ok(entries[0].includes(adminId(SECOND)));
  for (const email of [SECOND, THIRD]) assert.ok(!entries.join().includes(email), email);
});

await step("管理者が全員入れなくなったときの手順で、パスキーを登録し直せる", async () => {
  runDocumentedSql("管理者が全員入れなくなったとき", FIRST);
  assert.equal((await callApi(main.context, "/admin")).headers()["location"], "/admin/login", "失くした端末は使えない");
  const fresh = await openBrowser();
  await enterCode(fresh.page, FIRST);
  await registerPasskey(fresh.page);
});

await browser.close();

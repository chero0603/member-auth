// ローカルでの通し確認。使い方: npm run test:e2e
//
// - 別ポート（8788）・別の保存先（.wrangler/e2e）で wrangler dev を起動するので、
//   ふだんの npm run dev のデータには触れない。
// - メールは送らず（MAIL_TRANSPORT=console）、ログに出たコードを読み取る。
// - 「10分たったセッション」は、ローカル D1 の SQLite ファイルを直接書き換えて作る。
// - パスキーは Playwright（Chromium）の仮想認証器で確かめる。Playwright がなければ省く。
import { spawn, spawnSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { randomBytes, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { join } from "node:path";
import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";

const PORT = Number(process.env.E2E_PORT ?? 8788);
const B = `http://localhost:${PORT}`;
const PERSIST = ".wrangler/e2e";
const ENV_FILE = join(PERSIST, "e2e.env");
const isWin = process.platform === "win32";
const wranglerEnv = { ...process.env, WRANGLER_SEND_METRICS: "false", CI: "1" };

// ---------- 準備 ----------

rmSync(PERSIST, { recursive: true, force: true });
mkdirSync(PERSIST, { recursive: true });
writeFileSync(
  ENV_FILE,
  [
    `BASE_URL=${B}`,
    `BETTER_AUTH_SECRET=${randomBytes(32).toString("base64")}`,
    "MAIL_TRANSPORT=console",
    "MAIL_FROM=no-reply@example.jp",
    // 転送先URLの確認だけに使うダミー値
    "LINE_CHANNEL_ID=1234567890",
    "LINE_CHANNEL_SECRET=e2e-dummy",
    "GOOGLE_CLIENT_ID=e2e-dummy.apps.googleusercontent.com",
    "GOOGLE_CLIENT_SECRET=e2e-dummy",
    "TURNSTILE_SITE_KEY=",
    "TURNSTILE_SECRET_KEY=",
  ].join("\n") + "\n",
);

const migrate = spawnSync("npx", ["wrangler", "d1", "migrations", "apply", "DB", "--local", "--persist-to", PERSIST], {
  env: wranglerEnv,
  encoding: "utf8",
  shell: isWin,
});
if (migrate.status !== 0) {
  console.error(migrate.stdout, migrate.stderr);
  process.exit(1);
}

try {
  await fetch(`${B}/`);
  console.error(`ポート ${PORT} がすでに使われています。E2E_PORT=8790 npm run test:e2e のように別のポートを指定してください。`);
  process.exit(1);
} catch {}

let log = "";
const dev = spawn(
  "npx",
  ["wrangler", "dev", "--port", String(PORT), "--ip", "127.0.0.1", "--persist-to", PERSIST, "--env-file", ENV_FILE, "--show-interactive-dev-session=false"],
  // 子プロセス（wrangler・workerd）ごと止められるよう、別のプロセスグループで起動する
  { env: wranglerEnv, shell: isWin, detached: !isWin },
);
dev.stdout.on("data", (d) => {
  log += d;
  if (process.env.E2E_VERBOSE) process.stdout.write(d);
});
dev.stderr.on("data", (d) => {
  log += d;
  if (process.env.E2E_VERBOSE) process.stderr.write(d);
});
const stopDev = () => {
  if (dev.exitCode !== null) return;
  try {
    if (isWin) spawnSync("taskkill", ["/pid", String(dev.pid), "/T", "/F"]);
    else process.kill(-dev.pid, "SIGTERM");
  } catch {}
};
process.on("exit", stopDev);
process.on("SIGINT", () => process.exit(130));

for (let i = 0; ; i++) {
  try {
    if ((await fetch(`${B}/assets/app.css`)).ok) break;
  } catch {}
  if (i > 90) {
    console.error("wrangler dev が起動しませんでした\n" + log);
    process.exit(1);
  }
  await sleep(1000);
}

const dbFile = (() => {
  const dir = join(PERSIST, "v3", "d1", "miniflare-D1DatabaseObject");
  const name = readdirSync(dir).find((f) => f.endsWith(".sqlite") && f !== "metadata.sqlite");
  return join(dir, name);
})();
const db = new DatabaseSync(dbFile);
const q = (sql, ...args) => db.prepare(sql).all(...args);
const one = (sql, ...args) => db.prepare(sql).get(...args);
const userId = (email) => one('SELECT "id" FROM "user" WHERE "email" = ?', email)?.id;
/** セッションを「ログインから1時間たった」状態にする */
const ageSessions = (uid) =>
  db.prepare('UPDATE "session" SET "createdAt" = ? WHERE "userId" = ?').run(new Date(Date.now() - 3600_000).toISOString(), uid);
/** コード送信の回数制限（同じアドレスは60秒あける）をテストのために消す */
const resetThrottle = () => db.exec('DELETE FROM "throttle"');

// ---------- メール（ログ）----------

function mails(since = 0) {
  const out = [];
  const re = /\[mail\] to=(\S+)\n\[mail\] subject=([^\n]*)\n([\s\S]*?)(?=\n\[mail\]|\n\[wrangler|\n\S*\[\d|$)/g;
  for (const m of log.slice(since).matchAll(re)) out.push({ to: m[1], subject: m[2], body: m[3] });
  return out;
}
async function waitMail(pred, since, timeout = 8000) {
  for (const end = Date.now() + timeout; Date.now() < end; await sleep(200)) {
    const found = mails(since).find(pred);
    if (found) return found;
  }
  throw new Error("メールがログに出ませんでした");
}
const codeOf = (mail) => mail.subject.match(/\d{6}/)[0];

// ---------- Cookie を保持する簡単なクライアント ----------

const UA = {
  iphone:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
  windows: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36",
};

class Client {
  cookies = new Map();
  constructor(ua) {
    this.ua = ua;
  }
  store(res) {
    for (const c of res.headers.getSetCookie()) {
      const [pair, ...attrs] = c.split(";");
      const i = pair.indexOf("=");
      const k = pair.slice(0, i).trim();
      const v = pair.slice(i + 1).trim();
      if (!v || attrs.some((a) => /^\s*max-age=0\s*$/i.test(a))) this.cookies.delete(k);
      else this.cookies.set(k, v);
    }
  }
  async req(method, path, { form, json } = {}) {
    const headers = { "user-agent": this.ua, cookie: [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; ") };
    let body;
    if (method !== "GET") headers.origin = B;
    if (form) {
      headers["content-type"] = "application/x-www-form-urlencoded";
      body = new URLSearchParams(form).toString();
    }
    if (json) {
      headers["content-type"] = "application/json";
      body = JSON.stringify(json);
    }
    const res = await fetch(B + path, { method, headers, body, redirect: "manual" });
    this.store(res);
    const loc = res.headers.get("location");
    const location = loc && (loc.startsWith(B) ? loc.slice(B.length) : loc);
    return { status: res.status, location, headers: res.headers, text: await res.text() };
  }
  get(path) {
    return this.req("GET", path);
  }
  post(path, form = {}) {
    return this.req("POST", path, { form });
  }
  json(path, json) {
    return this.req("POST", path, { json });
  }
  /** メールのコードでログインする */
  async loginByEmail(email) {
    resetThrottle();
    const mark = log.length;
    const sent = await this.post("/login/email", { email });
    assert.equal(sent.location, "/login/email/code", sent.text);
    const mail = await waitMail((m) => m.to === email && /ログインコード/.test(m.subject), mark);
    const done = await this.post("/login/email/verify", { otp: codeOf(mail) });
    assert.equal(done.location, "/mypage", done.text);
  }
}

// ---------- 確認の実行 ----------

let passed = 0;
async function step(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`✔ ${name}`);
  } catch (e) {
    console.error(`✘ ${name}\n`, e);
    console.error("---- wrangler dev のログ（末尾）----\n" + log.slice(-4000));
    process.exit(1);
  }
}

const EMAIL = "taro@example.com";
const NEW_EMAIL = "taro.new@example.com";
const OTHER = "jiro@example.com";
const A = new Client(UA.iphone); // 端末A（iPhone）
const Bdev = new Client(UA.windows); // 端末B（Windows）
const anon = new Client(UA.iphone);

await step("ログイン画面とセキュリティヘッダー", async () => {
  const r = await anon.get("/");
  assert.equal(r.status, 200);
  assert.match(r.headers.get("content-security-policy"), /frame-ancestors 'none'/);
  assert.match(r.headers.get("content-security-policy"), /form-action 'self' https:\/\/access\.line\.me https:\/\/accounts\.google\.com/);
  assert.equal(r.headers.get("x-frame-options"), "DENY");
  assert.equal(r.headers.get("cache-control"), "no-store");
  for (const label of ["LINEでログイン", "Googleでログイン", "メールアドレスでログイン", "顔・指紋でログイン"]) assert.ok(r.text.includes(label), label);
});

await step("他サイトからのフォーム送信は 403", async () => {
  const res = await fetch(`${B}/login/email`, {
    method: "POST",
    headers: { origin: "https://evil.example", "content-type": "application/x-www-form-urlencoded" },
    body: "email=a%40example.com",
    redirect: "manual",
  });
  assert.equal(res.status, 403);
});

await step("画面から呼ぶ API は /api/auth から直接は呼べない（404）", async () => {
  for (const path of ["/email-otp/send-verification-otp", "/sign-in/email-otp", "/email-otp/request-email-change", "/change-email"]) {
    const r = await anon.json(`/api/auth${path}`, { email: "a@example.com", type: "sign-in" });
    assert.equal(r.status, 404, path);
  }
});

await step("未ログインでは /api/me は 401、マイページはログイン画面へ", async () => {
  assert.equal((await anon.get("/api/me")).status, 401);
  assert.equal((await anon.get("/mypage")).location, "/");
});

await step("LINE ログインの転送先（メールアドレスの権限は求めない）", async () => {
  const r = await anon.post("/login/line");
  const url = new URL(r.location);
  assert.equal(url.origin, "https://access.line.me");
  assert.equal(url.searchParams.get("scope"), "openid profile");
  assert.equal(url.searchParams.get("redirect_uri"), `${B}/api/auth/callback/line`);
});

await step("Google ログインの転送先（アカウント選択を出す）", async () => {
  const r = await anon.post("/login/google");
  const url = new URL(r.location);
  assert.equal(url.origin, "https://accounts.google.com");
  assert.equal(url.searchParams.get("prompt"), "select_account");
});

await step("メールのコードで会員登録（端末A）。登録直後は通知しない", async () => {
  const mark = log.length;
  const sent = await A.post("/login/email", { email: EMAIL });
  assert.equal(sent.location, "/login/email/code");
  const mail = await waitMail((m) => m.to === EMAIL, mark);
  assert.match(mail.body, /5分/);
  assert.doesNotMatch(mail.body, /https?:\/\//, "メールにリンクを入れない");
  const wrong = await A.post("/login/email/verify", { otp: codeOf(mail) === "000000" ? "111111" : "000000" });
  assert.equal(wrong.status, 400);
  assert.match(wrong.text, /コードが違います/);
  const ok = await A.post("/login/email/verify", { otp: codeOf(mail) });
  assert.equal(ok.location, "/mypage");
  const page = await A.get("/mypage");
  assert.equal(page.status, 200);
  assert.ok(page.text.includes(EMAIL));
  assert.ok(page.text.includes("iPhone・Safari"));
  const devices = q('SELECT "notifiedAt" FROM "knownDevice" WHERE "userId" = ?', userId(EMAIL));
  assert.equal(devices.length, 1);
  assert.equal(devices[0].notifiedAt, null);
  await sleep(1000);
  assert.equal(mails(mark).filter((m) => /新しい端末/.test(m.subject)).length, 0);
});

await step("コードの再送は60秒あける", async () => {
  const r = await new Client(UA.iphone).post("/login/email", { email: EMAIL });
  assert.equal(r.status, 400);
  assert.match(r.text, /秒たってから/);
});

await step("別の端末Bでログインすると通知メールが届く", async () => {
  const mark = log.length;
  await Bdev.loginByEmail(EMAIL);
  const mail = await waitMail((m) => m.to === EMAIL && /新しい端末/.test(m.subject), mark);
  assert.match(mail.body, /Windows・Chrome/);
  assert.doesNotMatch(mail.body, /https?:\/\//);
  assert.equal(q('SELECT 1 FROM "knownDevice" WHERE "userId" = ?', userId(EMAIL)).length, 2);
});

await step("端末Aのマイページに新しい端末の警告が出る（端末B自身には出ない）", async () => {
  const a = await A.get("/mypage");
  assert.match(a.text, /新しい端末からのログイン/);
  assert.match(a.text, /Windows・Chrome/);
  const b = await Bdev.get("/mypage");
  assert.doesNotMatch(b.text, /新しい端末からのログイン/);
});

await step("同じ端末でログインし直しても通知しない", async () => {
  assert.equal((await A.post("/logout")).location, "/");
  assert.equal((await A.get("/api/me")).status, 401);
  const mark = log.length;
  await A.loginByEmail(EMAIL);
  await sleep(1000);
  assert.equal(mails(mark).filter((m) => /新しい端末/.test(m.subject)).length, 0);
});

await step("ログインから10分以内なら、本人確認なしで重要操作の画面を開ける", async () => {
  assert.equal((await A.get("/email/change")).status, 200);
});

await step("10分たつと、重要操作は本人確認画面に回される（API の直接呼び出しも拒否）", async () => {
  ageSessions(userId(EMAIL));
  const r = await A.get("/email/change");
  assert.equal(r.location, "/reauth");
  const page = await A.get("/reauth");
  assert.match(page.text, /メールアドレスの登録・変更/);
  assert.match(page.text, /メール（taro@example\.com）にコードを送る/);
  assert.doesNotMatch(page.text, /LINEで確認/, "未登録の方法は出さない");
  const api = await A.json("/api/auth/link-social", { provider: "google" });
  assert.equal(api.status, 403);
  assert.equal(JSON.parse(api.text).code, "SESSION_NOT_FRESH");
  // マイページ（端末一覧）は古いセッションでも見られる
  assert.equal((await A.get("/mypage")).status, 200);
});

await step("メールのコードで本人確認すると元の操作に戻り、古いセッションは消える", async () => {
  resetThrottle();
  const uid = userId(EMAIL);
  const before = q('SELECT "id" FROM "session" WHERE "userId" = ?', uid).map((r) => r.id);
  const mark = log.length;
  const sent = await A.post("/reauth/email");
  assert.equal(sent.status, 200);
  const mail = await waitMail((m) => m.to === EMAIL, mark);
  const verified = await A.post("/reauth/email/verify", { otp: codeOf(mail) });
  assert.equal(verified.location, "/reauth/done");
  const done = await A.get("/reauth/done");
  assert.equal(done.location, "/email/change");
  assert.equal((await A.get("/email/change")).status, 200);
  const after = q('SELECT "id" FROM "session" WHERE "userId" = ?', uid).map((r) => r.id);
  assert.equal(after.length, before.length, "端末Aのセッションは入れ替わるだけ");
  await sleep(500);
  assert.equal(mails(mark).filter((m) => /新しい端末/.test(m.subject)).length, 0);
});

await step("メールアドレスを変更する（新しいアドレスにコードを送る）", async () => {
  resetThrottle();
  const mark = log.length;
  const sent = await A.post("/email/change", { email: NEW_EMAIL });
  assert.equal(sent.location, "/email/change/code");
  const mail = await waitMail((m) => m.to === NEW_EMAIL, mark);
  const done = await A.post("/email/change/verify", { otp: codeOf(mail) });
  assert.equal(done.location, "/mypage?done=email");
  const me = JSON.parse((await A.get("/api/me")).text);
  assert.equal(me.email, NEW_EMAIL);
  assert.equal(me.emailVerified, true);
});

await step("ほかの端末をログアウトする", async () => {
  assert.equal((await Bdev.get("/api/me")).status, 200);
  assert.equal((await A.post("/sessions/revoke-others")).location, "/mypage?done=revoked");
  assert.equal((await Bdev.get("/api/me")).status, 401);
  assert.equal((await A.get("/api/me")).status, 200);
});

await step("ログイン方法の解除（最後のログイン方法は外せない）", async () => {
  const uid = userId(NEW_EMAIL);
  const now = new Date().toISOString();
  const addGoogle = () =>
    db
      .prepare('INSERT INTO "account" ("id", "accountId", "providerId", "userId", "createdAt", "updatedAt") VALUES (?, ?, ?, ?, ?, ?)')
      .run(randomUUID(), "google-sub-1", "google", uid, now, now);
  addGoogle();
  assert.match((await A.get("/mypage")).text, /href="\/unlink\/google"/);
  // メールアドレスが未確認ならメールでログインできないので、Google が最後の方法になる
  db.prepare('UPDATE "user" SET "emailVerified" = 0 WHERE "id" = ?').run(uid);
  assert.doesNotMatch((await A.get("/mypage")).text, /href="\/unlink\/google"/);
  assert.equal((await A.post("/unlink/google")).location, "/mypage");
  assert.equal(q('SELECT 1 FROM "account" WHERE "userId" = ? AND "providerId" = ?', uid, "google").length, 1);
  db.prepare('UPDATE "user" SET "emailVerified" = 1 WHERE "id" = ?').run(uid);
  assert.equal((await A.get("/unlink/google")).status, 200);
  assert.equal((await A.post("/unlink/google")).location, "/mypage?done=unlinked");
  assert.equal(q('SELECT 1 FROM "account" WHERE "userId" = ? AND "providerId" = ?', uid, "google").length, 0);
});

await step("本人確認の途中で別の会員としてログインすると、操作を中止する", async () => {
  ageSessions(userId(NEW_EMAIL));
  assert.equal((await A.get("/account/delete")).location, "/reauth");
  await A.loginByEmail(OTHER); // 本人確認画面を開いたまま、別のアドレスでログイン
  const done = await A.get("/reauth/done");
  assert.equal(done.status, 200);
  assert.match(done.text, /操作を中止しました/);
  assert.ok(userId(NEW_EMAIL), "退会されていない");
  await A.post("/logout");
  await A.loginByEmail(NEW_EMAIL);
});

await step("パスキーの登録・ログイン・本人確認・削除（Playwright の仮想認証器）", async () => {
  let chromium;
  try {
    ({ chromium } = createRequire(import.meta.url)("playwright"));
  } catch {
    console.log("  （Playwright がないため省略。npm i -D playwright && npx playwright install chromium で確認できます）");
    return;
  }
  const PK_EMAIL = "hanako@example.com";
  const browser = await chromium.launch();
  try {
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

    resetThrottle();
    let mark = log.length;
    await page.goto(`${B}/login/email`);
    await page.fill("#email", PK_EMAIL);
    await page.click("text=コードを送る");
    await page.waitForURL(`${B}/login/email/code`);
    await page.fill("#otp", codeOf(await waitMail((m) => m.to === PK_EMAIL, mark)));
    await page.click("text=確認する");
    await page.waitForURL(`${B}/mypage`);

    await page.click("text=顔・指紋でログインできるようにする");
    await page.waitForURL(`${B}/passkeys/add`);
    await page.click("text=この端末に保存する");
    await page.waitForURL(`${B}/mypage?done=passkey`);
    const uid = userId(PK_EMAIL);
    const pk = one('SELECT "id" FROM "passkey" WHERE "userId" = ?', uid);
    assert.ok(pk, "パスキーが保存された");
    assert.match(await page.content(), /顔・指紋（パスキー）/);

    await page.click("text=ログアウト");
    await page.waitForURL(`${B}/`);
    await page.click("text=顔・指紋でログイン");
    await page.waitForURL(`${B}/mypage`);

    ageSessions(uid);
    await page.goto(`${B}/passkeys/${pk.id}/delete`);
    await page.waitForURL(`${B}/reauth`);
    await page.click("text=顔・指紋で確認");
    await page.waitForURL(`${B}/passkeys/${pk.id}/delete`);
    await page.click("button:has-text('削除する')");
    await page.waitForURL(`${B}/mypage?done=passkey-deleted`);
    assert.equal(q('SELECT 1 FROM "passkey" WHERE "userId" = ?', uid).length, 0);
    assert.deepEqual(problems, [], "ブラウザのエラー（CSP 違反を含む）がない");
  } finally {
    await browser.close();
  }
});

await step("退会すると会員情報と関連データが消える", async () => {
  const uid = userId(NEW_EMAIL);
  assert.equal((await A.get("/account/delete")).status, 200);
  assert.equal((await A.post("/account/delete")).location, "/?done=deleted");
  assert.equal((await A.get("/api/me")).status, 401);
  assert.match((await A.get("/?done=deleted")).text, /退会しました/);
  for (const table of ["user", "session", "account", "knownDevice", "passkey"]) {
    const col = table === "user" ? "id" : "userId";
    assert.equal(q(`SELECT 1 FROM "${table}" WHERE "${col}" = ?`, uid).length, 0, table);
  }
});

console.log(`\nすべての確認が通りました（${passed}件）`);
db.close();
stopDev();
process.exit(0);

// ローカルでの通し確認。使い方: npm test（型チェックのあとに実行する）
//
// - 別ポート（8788）・別の保存先（.wrangler/e2e）で wrangler dev を起動するので、
//   ふだんの npm run dev のデータには触れない。
// - メール・SMS は送らず（MAIL_TRANSPORT=console・SMS_TRANSPORT=console）、ログに出たコードを読み取る。
//   最後の 3 項目は、送信方法を変えて起動し直す。2 項目はメール・SMS の送り先を届かないアドレスにして、送れなかったときの
//   画面を確かめる。最後の 1 項目は、ここで起動する仮の SMTP サーバーにメールを送る（MAIL_TRANSPORT=smtp）。
// - 「10分たったセッション」は、ローカル D1 の SQLite ファイルを直接書き換えて作る。
// - パスキーは Playwright（Chromium）の仮想認証器で確かめる。Chromium がなければ最初に自動でダウンロードする。
import { spawn, spawnSync } from "node:child_process";
import { createServer } from "node:net";
import { DatabaseSync } from "node:sqlite";
import { readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { join } from "node:path";
import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import { chromium } from "playwright";
import { writeIsolatedEnv } from "./isolated-env.mjs";

const PORT = Number(process.env.E2E_PORT ?? 8788);
const B = `http://localhost:${PORT}`;
const PERSIST = ".wrangler/e2e";
const isWin = process.platform === "win32";
const wranglerEnv = { ...process.env, WRANGLER_SEND_METRICS: "false", CI: "1" };

// ---------- 準備 ----------

rmSync(PERSIST, { recursive: true, force: true });
// 実際の秘密の値（~/.config/member-auth/dev.vars）は使わない。ダミー値の env ファイルを --env-file で渡す
const ENV_FILE = writeIsolatedEnv(PERSIST, B);

const migrate = spawnSync("npx", ["wrangler", "d1", "migrations", "apply", "DB", "--local", "--persist-to", PERSIST], {
  env: wranglerEnv,
  encoding: "utf8",
  shell: isWin,
});
if (migrate.status !== 0) {
  console.error(migrate.stdout, migrate.stderr);
  process.exit(1);
}

// パスキーの確認に使う Chromium。ダウンロード済みなら何もしない（Playwright を更新したときは新しい版を入れる）
const browserInstall = spawnSync("npx", ["playwright", "install", "--only-shell", "chromium"], {
  stdio: "inherit",
  shell: isWin,
});
if (browserInstall.status !== 0) {
  console.error(
    "Chromium のダウンロードに失敗しました。ネットワークを確かめて、もう一度 npm test を実行してください。",
  );
  process.exit(1);
}

try {
  await fetch(`${B}/`);
  console.error(`ポート ${PORT} がすでに使われています。E2E_PORT=8790 npm test のように別のポートを指定してください。`);
  process.exit(1);
} catch {}

let log = "";
let dev;
/** envFile の設定で wrangler dev を起動し、応答するまで待つ */
async function startDev(envFile) {
  dev = spawn(
    "npx",
    [
      "wrangler",
      "dev",
      "--port",
      String(PORT),
      "--ip",
      "127.0.0.1",
      "--persist-to",
      PERSIST,
      "--env-file",
      envFile,
      "--show-interactive-dev-session=false",
    ],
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
  for (let i = 0; ; i++) {
    try {
      if ((await fetch(`${B}/assets/app.css`)).ok) return;
    } catch {}
    if (i > 90) {
      console.error("wrangler dev が起動しませんでした\n" + log);
      process.exit(1);
    }
    await sleep(1000);
  }
}
const stopDev = () => {
  if (dev.exitCode !== null) return;
  try {
    if (isWin) spawnSync("taskkill", ["/pid", String(dev.pid), "/T", "/F"]);
    else process.kill(-dev.pid, "SIGTERM");
  } catch {}
};
/**
 * 止めてから envFile の設定で起動し直す（保存先とポートは同じ）。前のプロセスが終わり、ポートが接続を断るように
 * なるまで待ってから起動する（応答が遅いだけのときは、まだ止まっていないとみなす）
 */
async function restartDev(envFile) {
  const exited = dev.exitCode === null ? new Promise((resolve) => dev.once("exit", resolve)) : Promise.resolve();
  stopDev();
  await Promise.race([exited, sleep(10_000)]);
  for (let i = 0; ; i++) {
    try {
      await fetch(`${B}/assets/app.css`, { signal: AbortSignal.timeout(1000) });
    } catch (e) {
      if (e?.cause?.code === "ECONNREFUSED") break;
    }
    if (i > 50) throw new Error("wrangler dev が止まりませんでした");
    await sleep(200);
  }
  await startDev(envFile);
}
process.on("exit", stopDev);
process.on("SIGINT", () => process.exit(130));

await startDev(ENV_FILE);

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
  db
    .prepare('UPDATE "session" SET "createdAt" = ? WHERE "userId" = ?')
    .run(new Date(Date.now() - 3600_000).toISOString(), uid);
/** コード送信の回数制限（再送の間隔・回数の上限）をテストのために消す */
const resetThrottle = () => db.exec('DELETE FROM "throttle"');
/** 送り先の回数制限の記録を、sec 秒前に送ったことにする（待ち時間を早送りする） */
const throttleKey = (prefix, value) => `${prefix}${createHash("sha256").update(value).digest("hex")}`;
const rewindThrottle = (key, sec) =>
  db.prepare('UPDATE "throttle" SET "lastAt" = "lastAt" - ? WHERE "key" = ?').run(sec * 1000, key);
const waitOf = (html) => Number(html.match(/data-wait="(\d+)"/)?.[1] ?? 0);
/** SMS の回数制限だけを消す（メールの制限は残す） */
const resetSmsThrottle = () => db.exec(`DELETE FROM "throttle" WHERE "key" LIKE 'sms:%'`);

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

// ---------- SMS（ログ）----------

function smses(since = 0) {
  return [...log.slice(since).matchAll(/\[sms\] to=(\S+)\n([\s\S]*?)\n\[sms\] end/g)].map((m) => ({
    to: m[1],
    text: m[2],
  }));
}
async function waitSms(to, since, timeout = 8000) {
  for (const end = Date.now() + timeout; Date.now() < end; await sleep(200)) {
    const found = smses(since).find((m) => m.to === to);
    if (found) return found;
  }
  throw new Error(`SMS（${to}）がログに出ませんでした`);
}
const smsCode = (sms) => sms.text.match(/確認コード (\d{6})/)[1];

// ---------- メール（仮の SMTP サーバー）----------

/** RFC 2047 の B 方式（UTF-8）の語を読み戻す。折り返しでつながった語のあいだの空白は除く */
const decodeWords = (value) =>
  value
    .replace(/\?=\s+=\?/g, "?==?")
    .replace(/=\?UTF-8\?B\?([A-Za-z0-9+/=]+)\?=/gi, (_, b64) => Buffer.from(b64, "base64").toString("utf8"));

/** DATA で受けたメールから、件名・差出人の名前・本文（base64）を読み戻す */
function parseSmtpMail(raw) {
  const blank = raw.indexOf("\r\n\r\n");
  const headers = raw.slice(0, blank).replace(/\r\n[ \t]/g, " ");
  const header = (name) => headers.match(new RegExp(`^${name}: (.*)$`, "mi"))?.[1] ?? "";
  return {
    subject: decodeWords(header("Subject")),
    fromName: decodeWords(header("From")).replace(/\s*<[^>]*>$/, ""),
    body: Buffer.from(raw.slice(blank + 4).replace(/\r\n/g, ""), "base64").toString("utf8"),
  };
}

/**
 * MAIL_TRANSPORT=smtp を確かめる仮の SMTP サーバー。127.0.0.1 の空いているポートで受け、暗号化しない（本番の送り先には
 * 暗号化してしか送らないが、送り先がこの PC なら暗号化しない。src/config.ts の smtpSettings）。AUTH PLAIN でユーザー
 * e2e と password だけを通し、受けたメールを inbox に入れる
 */
async function startSmtpServer(password) {
  const inbox = [];
  const sockets = new Set();
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => {});
    const reply = (text) => socket.write(`${text}\r\n`);
    let buffer = "";
    let data = null;
    let envelope = {};
    const onCommand = (line) => {
      const verb = line.split(" ", 1)[0].toUpperCase();
      const address = line.match(/<([^>]*)>/)?.[1];
      switch (verb) {
        case "EHLO":
          return reply("250-e2e.localhost\r\n250 AUTH PLAIN");
        case "AUTH": {
          const ok = line === `AUTH PLAIN ${Buffer.from(`\0e2e\0${password}`).toString("base64")}`;
          return reply(ok ? "235 2.7.0 Authentication successful" : "535 5.7.8 Authentication failed");
        }
        case "MAIL":
          envelope = { from: address };
          return reply("250 2.1.0 Ok");
        case "RCPT":
          envelope.to = address;
          return reply("250 2.1.5 Ok");
        case "DATA":
          data = [];
          return reply("354 End data with <CR><LF>.<CR><LF>");
        case "QUIT":
          reply("221 2.0.0 Bye");
          return socket.end();
        default:
          return reply("502 5.5.2 Error: command not recognized");
      }
    };
    reply("220 e2e.localhost ESMTP");
    socket.on("data", (chunk) => {
      buffer += chunk.toString("latin1");
      for (let i = buffer.indexOf("\r\n"); i >= 0; i = buffer.indexOf("\r\n")) {
        const line = buffer.slice(0, i);
        buffer = buffer.slice(i + 2);
        if (!data) onCommand(line);
        else if (line !== ".") data.push(line);
        else {
          inbox.push({ ...envelope, ...parseSmtpMail(data.join("\r\n")) });
          data = null;
          reply("250 2.0.0 Ok: queued");
        }
      }
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    port: server.address().port,
    /** pred に合うメールが届くまで待つ */
    async wait(pred, timeout = 8000) {
      for (const end = Date.now() + timeout; Date.now() < end; await sleep(200)) {
        const found = inbox.find(pred);
        if (found) return found;
      }
      throw new Error("メールが仮の SMTP サーバーに届きませんでした");
    },
    /** 待ち受けをやめ、つながっている接続も切る（このあとの接続は断られる） */
    close() {
      for (const socket of sockets) socket.destroy();
      return new Promise((resolve) => server.close(resolve));
    },
  };
}

// ---------- Cookie を保持する簡単なクライアント ----------

const UA = {
  iphone:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
  windows:
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36",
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
  /** 電話番号を SMS で登録する（ログインから10分以内の状態で呼ぶ） */
  async registerPhone(phone, e164) {
    resetSmsThrottle();
    const mark = log.length;
    const sent = await this.post("/phone/change", { phone });
    assert.equal(sent.location, "/phone/change/code", sent.text);
    const done = await this.post("/phone/change/verify", { otp: smsCode(await waitSms(e164, mark)) });
    assert.equal(done.location, "/mypage?done=phone", done.text);
  }
  /** 会員登録の画面で、お名前と電話番号を入力し、SMS のコードで確認する（メールアドレスは確認済みの会員） */
  async onboard(familyName, givenName, phone, e164) {
    resetSmsThrottle();
    const mark = log.length;
    const sent = await this.post("/onboarding", { familyName, givenName, phone });
    assert.equal(sent.location, "/onboarding/verify", sent.text);
    const done = await this.post("/onboarding/verify", { smsOtp: smsCode(await waitSms(e164, mark)) });
    assert.equal(done.location, "/mypage?done=registered", done.text);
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
const PHONE_A = { input: "090-1111-2222", e164: "+819011112222" };
const PHONE_A2 = { input: "０８０ ３３３３ ４４４４", e164: "+818033334444" }; // 全角・空白入りでも受け付ける
const A = new Client(UA.iphone); // 端末A（iPhone）
const Bdev = new Client(UA.windows); // 端末B（Windows）
const anon = new Client(UA.iphone);

await step("ログイン画面とセキュリティヘッダー", async () => {
  const r = await anon.get("/");
  assert.equal(r.status, 200);
  assert.match(r.headers.get("content-security-policy"), /frame-ancestors 'none'/);
  assert.match(
    r.headers.get("content-security-policy"),
    /form-action 'self' https:\/\/access\.line\.me https:\/\/accounts\.google\.com/,
  );
  assert.equal(r.headers.get("x-frame-options"), "DENY");
  assert.equal(r.headers.get("cache-control"), "no-store");
  for (const label of [
    "LINEでログイン",
    "Googleでログイン",
    "メールアドレスでログイン",
    "電話番号（SMS）でログイン",
    "顔・指紋でログイン",
  ]) {
    assert.ok(r.text.includes(label), label);
  }
  // エラーのコードは、文言の表が自分で持つものだけを引く（constructor などは、知らないコードと同じ表示）
  for (const code of ["constructor", "toString", "__proto__", "unknown"]) {
    const page = await anon.get(`/?error=${code}`);
    assert.match(page.text, /role="alert">ログインできませんでした。もう一度お試しください。</, code);
  }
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
  for (const path of [
    "/email-otp/send-verification-otp",
    "/sign-in/email-otp",
    "/email-otp/request-email-change",
    "/change-email",
    "/phone-number/send-otp",
    "/phone-number/verify",
    "/sign-in/phone-number",
  ]) {
    const r = await anon.json(`/api/auth${path}`, {
      email: "a@example.com",
      type: "sign-in",
      phoneNumber: "+819011112222",
      code: "123456",
    });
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
  // お名前と電話番号の登録が済むまで、マイページは登録の画面に回される
  assert.equal((await A.get("/mypage")).location, "/onboarding");
  const form = await A.get("/onboarding");
  assert.match(form.text, /id="familyName"/);
  assert.match(form.text, /id="phone"/);
  assert.doesNotMatch(form.text, /id="email"/, "確認済みのメールアドレスは入力させない");
  assert.match(form.text, /taro@example\.com（確認済み）/);
  assert.equal(JSON.parse((await A.get("/api/me")).text).onboarded, false);
  // 入力の誤りはまとめて知らせる
  const bad = await A.post("/onboarding", { familyName: "", givenName: "太郎", phone: "03-1234-5678" });
  assert.equal(bad.status, 400);
  assert.match(bad.text, /姓と名/);
  assert.match(bad.text, /携帯電話の番号/);
  assert.match(bad.text, /value="太郎"/, "入力した内容は残す");
  await A.onboard("山田", "太郎", PHONE_A.input, PHONE_A.e164);
  const page = await A.get("/mypage?done=registered");
  assert.equal(page.status, 200);
  assert.match(page.text, /会員登録が完了しました/);
  assert.ok(page.text.includes(EMAIL));
  assert.ok(page.text.includes("山田 太郎"));
  assert.ok(page.text.includes("090-1111-2222"));
  const me = JSON.parse((await A.get("/api/me")).text);
  assert.equal(me.onboarded, true);
  assert.equal(me.phoneNumber, PHONE_A.e164);
  assert.equal(me.familyName, "山田");
  assert.ok(page.text.includes("iPhone・Safari"));
  const devices = q('SELECT "notifiedAt" FROM "knownDevice" WHERE "userId" = ?', userId(EMAIL));
  assert.equal(devices.length, 1);
  assert.equal(devices[0].notifiedAt, null);
  await sleep(1000);
  assert.equal(mails(mark).filter((m) => /新しい端末/.test(m.subject)).length, 0);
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
  // マイページのお知らせのコードも、表が自分で持つものだけを引く（constructor などは何も出さない）
  assert.match((await A.get("/mypage?done=profile")).text, /class="alert info"/);
  for (const code of ["constructor", "toString", "__proto__", "unknown"]) {
    const page = await A.get(`/mypage?done=${code}`);
    assert.equal(page.status, 200, code);
    assert.doesNotMatch(page.text, /class="alert info"/, code);
  }
});

await step("10分たつと、重要操作は本人確認画面に回される（API の直接呼び出しも拒否）", async () => {
  ageSessions(userId(EMAIL));
  const r = await A.get("/email/change");
  assert.equal(r.location, "/reauth");
  const page = await A.get("/reauth");
  assert.match(page.text, /メールアドレスの登録・変更/);
  assert.match(page.text, /メール（taro@example\.com）にコードを送る/);
  assert.doesNotMatch(page.text, /LINEで確認/, "未登録の方法は出さない");
  // 本人確認のエラーのコードも、表が自分で持つものだけを引く
  for (const code of ["constructor", "toString", "__proto__", "unknown"]) {
    const p = await A.get(`/reauth?error=${code}`);
    assert.match(p.text, /role="alert">本人確認ができませんでした。もう一度お試しください。</, code);
  }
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

await step("電話番号とお名前の入力チェック（携帯電話の番号だけ）。API からは変えられない", async () => {
  for (const phone of ["03-1234-5678", "090-1234-567", "+1 415 555 0100"]) {
    const r = await A.post("/phone/change", { phone });
    assert.equal(r.status, 400, phone);
    assert.match(r.text, /携帯電話の番号/);
  }
  assert.match((await A.post("/phone/change", { phone: PHONE_A.input })).text, /今と同じ電話番号です/);
  const bad = await A.post("/profile", { familyName: "山田", givenName: " " });
  assert.equal(bad.status, 400);
  assert.match(bad.text, /姓と名/);
  await A.json("/api/auth/update-user", { familyName: "偽名", phoneNumber: "+819099999999" });
  const u = one('SELECT "familyName", "phoneNumber" FROM "user" WHERE "id" = ?', userId(NEW_EMAIL));
  assert.deepEqual({ ...u }, { familyName: "山田", phoneNumber: PHONE_A.e164 });
});

await step("電話番号でログイン（以前ログインした端末は SMS のコードだけ）", async () => {
  await A.post("/logout");
  resetThrottle();
  const mark = log.length;
  const sent = await A.post("/login/phone", { phone: PHONE_A.input });
  assert.equal(sent.location, "/login/phone/code");
  const sms = await waitSms(PHONE_A.e164, mark);
  assert.match(sms.text, /@localhost #\d{6}$/, "ドメインに結び付いたワンタイムコードの書式");
  const wrong = await A.post("/login/phone/verify", { otp: smsCode(sms) === "000000" ? "111111" : "000000" });
  assert.match(wrong.text, /コードが違います/);
  const ok = await A.post("/login/phone/verify", { otp: smsCode(sms) });
  assert.equal(ok.location, "/mypage");
  assert.equal((await A.get("/mypage")).status, 200);
  // SMS は同じ番号へ 1 日に 10 通まで。1 時間の上限が外れていても送らず、1 時間ごとの記録にも数えない
  resetThrottle();
  const twoHoursAgo = Date.now() - 7200_000;
  db.prepare('INSERT INTO "throttle" ("id", "key", "count", "windowStart", "lastAt") VALUES (?, ?, 10, ?, ?)').run(
    randomUUID(),
    throttleKey("sms:phone-day:", PHONE_A.e164),
    twoHoursAgo,
    twoHoursAgo,
  );
  const day = await new Client(UA.iphone).post("/login/phone", { phone: PHONE_A.input });
  assert.equal(day.status, 400);
  assert.match(day.text, /送信回数の上限に達しました/);
  assert.equal(one(`SELECT count(*) AS "n" FROM "throttle" WHERE "key" LIKE 'sms:phone:%'`).n, 0);
  resetThrottle();
});

await step("電話番号でログイン（新しい端末は、メールのコードも確かめる。機種変更を想定）", async () => {
  const C = new Client(UA.windows);
  resetThrottle();
  let mark = log.length;
  await C.post("/login/phone", { phone: PHONE_A.input });
  const verified = await C.post("/login/phone/verify", { otp: smsCode(await waitSms(PHONE_A.e164, mark)) });
  assert.equal(verified.location, "/login/email/code?from=phone");
  assert.equal((await C.get("/api/me")).status, 401, "SMS だけではまだログインしていない");
  const page = await C.get("/login/email/code?from=phone");
  assert.match(page.text, /新しい端末からのログインのため/);
  const mail = await waitMail((m) => m.to === NEW_EMAIL && /ログインコード/.test(m.subject), mark);
  mark = log.length;
  assert.equal((await C.post("/login/email/verify", { otp: codeOf(mail) })).location, "/mypage");
  assert.equal((await C.get("/mypage")).status, 200);
  await waitMail((m) => m.to === NEW_EMAIL && /新しい端末/.test(m.subject), mark);
});

await step("登録されていない番号には SMS を送らない（画面の応答は同じ）", async () => {
  resetThrottle();
  const mark = log.length;
  const c = new Client(UA.iphone);
  assert.equal((await c.post("/login/phone", { phone: "080-9999-8888" })).location, "/login/phone/code");
  await sleep(1000);
  assert.equal(smses(mark).length, 0);
  assert.match((await c.post("/login/phone/verify", { otp: "123456" })).text, /コードが違います/);
});

await step("ほかの会員が登録している番号は、SMS を受け取れた人に付け替え、前の会員にメールで知らせる", async () => {
  const J = new Client(UA.windows);
  await J.loginByEmail(OTHER);
  const mark = log.length;
  await J.registerPhone(PHONE_A.input, PHONE_A.e164);
  assert.equal(one('SELECT "phoneNumber" FROM "user" WHERE "id" = ?', userId(OTHER)).phoneNumber, PHONE_A.e164);
  assert.equal(one('SELECT "phoneNumber" FROM "user" WHERE "id" = ?', userId(NEW_EMAIL)).phoneNumber, null);
  await waitMail((m) => m.to === NEW_EMAIL && /電話番号を解除しました/.test(m.subject), mark);
  await waitMail((m) => m.to === OTHER && /電話番号を登録しました/.test(m.subject), mark);
  // 番号を外された会員は、次に開いたときに電話番号の登録を求められる
  assert.equal((await A.get("/mypage")).location, "/onboarding");
  await A.registerPhone(PHONE_A2.input, PHONE_A2.e164);
  assert.equal((await A.get("/mypage")).status, 200);
});

await step("SMS のコードで本人確認する", async () => {
  ageSessions(userId(NEW_EMAIL));
  assert.equal((await A.get("/profile")).location, "/reauth");
  const page = await A.get("/reauth");
  assert.match(page.text, /SMS（080-\*\*\*\*-4444）にコードを送る/);
  resetThrottle();
  const mark = log.length;
  assert.equal((await A.post("/reauth/phone")).status, 200);
  const done = await A.post("/reauth/phone/verify", { otp: smsCode(await waitSms(PHONE_A2.e164, mark)) });
  assert.equal(done.location, "/reauth/done");
  assert.equal((await A.get("/reauth/done")).location, "/profile");
  assert.equal((await A.get("/profile")).status, 200);
});

/** LINE で登録した直後の会員を作る（メールのコードでログインしたあと、LINE と同じ内部用アドレスに置き換える） */
async function lineLikeUser(tmpEmail) {
  const L = new Client(UA.iphone);
  await L.loginByEmail(tmpEmail);
  db.prepare('UPDATE "user" SET "email" = ?, "emailVerified" = 0 WHERE "email" = ?').run(
    `line-${randomUUID()}@noemail.invalid`,
    tmpEmail,
  );
  return L;
}

await step("LINE で登録した会員は、お名前・メール・電話を1画面で入力し、2つのコードを1画面で入力する", async () => {
  const L = await lineLikeUser("line-tmp1@example.com");
  const form = await L.get("/onboarding");
  for (const id of ["familyName", "givenName", "email", "phone"]) assert.match(form.text, new RegExp(`id="${id}"`), id);
  assert.match(form.text, /登録をやめる/);
  resetThrottle();
  const mark = log.length;
  const LINE_EMAIL = "line.user@example.com";
  const sent = await L.post("/onboarding", {
    familyName: "鈴木",
    givenName: "一郎",
    email: LINE_EMAIL,
    phone: "070-1234-0000",
  });
  assert.equal(sent.location, "/onboarding/verify");
  const page = await L.get("/onboarding/verify");
  assert.match(page.text, /id="emailOtp"/);
  assert.match(page.text, /id="smsOtp"/);
  const sms = smsCode(await waitSms("+817012340000", mark));
  const mail = codeOf(await waitMail((m) => m.to === LINE_EMAIL, mark));
  // 「入力した内容を直す」で戻って、送り先を変えずに送り直しても、新しいコードは送らない（届いたコードが使える）
  const mark2 = log.length;
  const back = await L.get("/onboarding");
  assert.match(back.text, /value="line\.user@example\.com"/, "前の入力を残す");
  assert.equal(
    (await L.post("/onboarding", { email: LINE_EMAIL, phone: "070-1234-0000" })).location,
    "/onboarding/verify",
  );
  await sleep(300);
  assert.equal(mails(mark2).length + smses(mark2).length, 0, "送り直していない");
  // メールのコードを間違えても、確認できた電話番号は登録され、メールのコードだけを入力し直す
  const partial = await L.post("/onboarding/verify", {
    smsOtp: sms,
    emailOtp: mail === "000000" ? "111111" : "000000",
  });
  assert.equal(partial.status, 400);
  assert.match(partial.text, /電話番号を確認しました/);
  assert.match(partial.text, /メールのコード：コードが違います/);
  assert.doesNotMatch(partial.text, /id="smsOtp"/);
  const done = await L.post("/onboarding/verify", { emailOtp: mail });
  assert.equal(done.location, "/mypage?done=registered");
  const me = JSON.parse((await L.get("/api/me")).text);
  assert.deepEqual(
    {
      email: me.email,
      emailVerified: me.emailVerified,
      phone: me.phoneNumber,
      name: `${me.familyName} ${me.givenName}`,
      onboarded: me.onboarded,
    },
    { email: LINE_EMAIL, emailVerified: true, phone: "+817012340000", name: "鈴木 一郎", onboarded: true },
  );
});

await step("すでに登録済みのメールアドレスはその場で知らせ、「登録をやめる」で作った会員情報を消せる", async () => {
  const L = await lineLikeUser("line-tmp2@example.com");
  const uid = one(
    'SELECT "id" FROM "user" WHERE "email" LIKE ? ORDER BY "createdAt" DESC',
    "line-%@noemail.invalid",
  ).id;
  resetThrottle();
  const r = await L.post("/onboarding", {
    familyName: "山田",
    givenName: "太郎",
    email: NEW_EMAIL,
    phone: "070-1234-0001",
  });
  assert.equal(r.status, 400);
  assert.match(r.text, /すでに会員登録されています/);
  assert.equal(
    one('SELECT "familyName" FROM "user" WHERE "id" = ?', uid).familyName,
    null,
    "誤りがあれば何も保存しない",
  );
  assert.equal((await L.post("/onboarding/cancel")).location, "/?done=cancelled");
  assert.equal(one('SELECT 1 AS "ok" FROM "user" WHERE "id" = ?', uid), undefined);
  assert.match((await L.get("/?done=cancelled")).text, /会員登録を取り消しました/);
  // 登録が済んだ会員・作ってから時間がたった会員は消せない
  assert.equal((await A.post("/onboarding/cancel")).location, "/onboarding");
  assert.ok(userId(NEW_EMAIL));
});

await step("Google で登録した会員は、Google のお名前を下書きとして入れておく", async () => {
  const G = new Client(UA.iphone);
  await G.loginByEmail("google.user@example.com");
  const uid = userId("google.user@example.com");
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const idToken = `${b64({ alg: "none" })}.${b64({ family_name: "高橋", given_name: "花子", email: "google.user@example.com" })}.x`;
  const now = new Date().toISOString();
  db.prepare(
    'INSERT INTO "account" ("id", "accountId", "providerId", "userId", "idToken", "createdAt", "updatedAt") VALUES (?, ?, ?, ?, ?, ?, ?)',
  ).run(randomUUID(), "google-sub-2", "google", uid, idToken, now, now);
  const form = await G.get("/onboarding");
  assert.match(form.text, /Google に登録されたお名前を入れています/);
  assert.match(form.text, /id="familyName"[^>]*value="高橋"/);
  assert.match(form.text, /id="givenName"[^>]*value="花子"/);
  assert.doesNotMatch(form.text, /id="email"/);
});

await step("ログイン方法の解除（最後のログイン方法は外せない）", async () => {
  const uid = userId(NEW_EMAIL);
  const now = new Date().toISOString();
  const addGoogle = () =>
    db
      .prepare(
        'INSERT INTO "account" ("id", "accountId", "providerId", "userId", "createdAt", "updatedAt") VALUES (?, ?, ?, ?, ?, ?)',
      )
      .run(randomUUID(), "google-sub-1", "google", uid, now, now);
  addGoogle();
  assert.match((await A.get("/mypage")).text, /href="\/unlink\/google"/);
  // メールアドレスが未確認ならメールでログインできないので、Google が最後の方法になる
  db.prepare('UPDATE "user" SET "emailVerified" = 0 WHERE "id" = ?').run(uid);
  assert.equal((await A.get("/mypage")).location, "/onboarding", "メールアドレスの登録が必要になる");
  assert.equal((await A.post("/unlink/google")).location, "/onboarding");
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
    await page.waitForURL(`${B}/onboarding`);
    db.prepare(
      'UPDATE "user" SET "phoneNumber" = ?, "phoneNumberVerified" = 1, "familyName" = ?, "givenName" = ? WHERE "email" = ?',
    ).run("+819055556666", "佐藤", "花子", PK_EMAIL);
    await page.goto(`${B}/mypage`);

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

// ここから最後までは、送信方法や送り先を変えて起動し直すので、最後に置く（送り先は戻さない）

/** 送信方法を Mailpit にし、送り先を何も待ち受けていないポートにした設定で起動し直す（ほかの設定・秘密は同じ） */
async function restartUnreachable(name, { mail = false, sms = false }) {
  let env = readFileSync(ENV_FILE, "utf8");
  if (mail) env = env.replace(/^MAIL_TRANSPORT=.*$/m, "MAIL_TRANSPORT=mailpit");
  if (sms) env = env.replace(/^SMS_TRANSPORT=.*$/m, "SMS_TRANSPORT=mailpit");
  const file = join(PERSIST, `${name}.env`);
  writeFileSync(file, `${env}MAILPIT_URL=http://127.0.0.1:1\n`);
  await restartDev(file);
  resetThrottle();
}
const ENTERED_EMAIL_FAILED = /コードを送れませんでした。メールアドレスを確かめて、もう一度お試しください。/;
const ENTERED_PHONE_FAILED = /コードを送れませんでした。電話番号を確かめて、もう一度お試しください。/;
const KNOWN_FAILED = /コードを送れませんでした。時間をおいて、もう一度お試しください。/;
const F_EMAIL = "saburo@example.com";
const F_PHONE = { input: "090-7777-8888", e164: "+819077778888" };
const F = new Client(UA.iphone); // 電話番号まで登録した会員
const R = new Client(UA.iphone); // メールのコードの入力画面まで進んだ人

await step(
  "SMS を送れなかったときは画面で知らせ、会員登録では送れたメールのコードを使い続ける（電話番号でのログインは応答を変えない）",
  async () => {
    // 起動し直す前に、会員を作っておく（秘密は同じなので、起動し直してもログインは続く）
    await F.loginByEmail(F_EMAIL);
    await F.onboard("鈴木", "三郎", F_PHONE.input, F_PHONE.e164);
    const FL = await lineLikeUser("line-tmp3@example.com");
    resetThrottle();
    assert.equal((await R.post("/login/email", { email: "goro@example.com" })).location, "/login/email/code");
    await restartUnreachable("sms-unreachable", { sms: true });

    // 会員登録: メールは送れて SMS が送れない。入力し直して送ると、送れたメールのコードを使い続ける
    const LINE_EMAIL = "line.fail@example.com";
    const form = { familyName: "鈴木", givenName: "四郎", email: LINE_EMAIL, phone: "070-1234-9999" };
    const mark = log.length;
    const first = await FL.post("/onboarding", form);
    assert.equal(first.status, 400, `会員登録: ${first.status} ${first.location}`);
    assert.match(first.text, ENTERED_PHONE_FAILED);
    await waitMail((m) => m.to === LINE_EMAIL, mark);
    // 再送の間隔（30 秒）は過ぎたことにする（間隔の制限で送られないのではなく、前のコードを使い続けることを確かめる）
    rewindThrottle(throttleKey("otp:email:", LINE_EMAIL), 60);
    resetSmsThrottle();
    const again = log.length;
    const second = await FL.post("/onboarding", form);
    assert.match(second.text, ENTERED_PHONE_FAILED);
    await sleep(1000);
    assert.equal(mails(again).filter((m) => m.to === LINE_EMAIL).length, 0, "メールのコードを送り直さない");

    const change = await F.post("/phone/change", { phone: "090-7777-9999" });
    assert.equal(change.status, 400, `電話番号の変更: ${change.status} ${change.location}`);
    assert.match(change.text, ENTERED_PHONE_FAILED);

    // 電話番号でのログインは、登録済みの番号でも、送れなかったことを出さない（README「設計書からの変更点」）
    const phoneLogin = await new Client(UA.iphone).post("/login/phone", { phone: F_PHONE.input });
    assert.equal(phoneLogin.location, "/login/phone/code", `電話番号でのログイン: ${phoneLogin.status}`);
  },
);

await step("メールを送れなかったときは画面で知らせる（本人確認と再送では、時間をおいてもらう）", async () => {
  await restartUnreachable("mail-unreachable", { mail: true, sms: true });

  const login = await new Client(UA.iphone).post("/login/email", { email: "shiro@example.com" });
  assert.equal(login.status, 400, `ログインコード: ${login.status} ${login.location}`);
  assert.match(login.text, ENTERED_EMAIL_FAILED);

  const change = await F.post("/email/change", { email: "saburo.new@example.com" });
  assert.equal(change.status, 400, `メールアドレスの変更: ${change.status} ${change.location}`);
  assert.match(change.text, ENTERED_EMAIL_FAILED);

  // コードの入力画面からの再送は、一度送れたアドレスなので、時間をおいてもらう
  const resend = await R.post("/login/email/resend");
  assert.equal(resend.status, 400, `再送: ${resend.status} ${resend.location}`);
  assert.match(resend.text, KNOWN_FAILED);

  // 本人確認は登録済みのアドレス・番号に送るので、宛先は直せない。時間をおいてもらう
  ageSessions(userId(F_EMAIL));
  assert.equal((await F.get("/profile")).location, "/reauth");
  for (const [path, what] of [
    ["/reauth/email", "メール"],
    ["/reauth/phone", "SMS"],
  ]) {
    const r = await F.post(path);
    assert.equal(r.status, 400, `本人確認（${what}）: ${r.status} ${r.location}`);
    assert.match(r.text, KNOWN_FAILED, what);
  }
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

    // 登録済みの会員が新しい端末でログインする（ログインコードと、新しい端末の通知の 2 通が届く）
    const C = new Client(UA.windows);
    const sent = await C.post("/login/email", { email: F_EMAIL });
    assert.equal(sent.location, "/login/email/code", sent.text);
    const mail = await smtp.wait((m) => m.to === F_EMAIL && /ログインコード/.test(m.subject));
    assert.equal(mail.from, "no-reply@example.jp");
    assert.equal(mail.fromName, "会員サービス", "差出人の名前は APP_NAME");
    assert.match(mail.subject, /^【会員サービス】ログインコード \d{6}$/);
    assert.match(mail.body, /^ログインコードは \d{6} です。\r\n5分以内に画面に入力してください。/);
    const done = await C.post("/login/email/verify", { otp: codeOf(mail) });
    assert.equal(done.location, "/mypage", done.text);
    const notice = await smtp.wait((m) => m.to === F_EMAIL && /新しい端末/.test(m.subject));
    assert.match(notice.body, /ログインがありました/);

    // SMTP サーバーが止まっていれば、送れなかったことを画面で知らせる
    await smtp.close();
    resetThrottle();
    const failed = await new Client(UA.iphone).post("/login/email", { email: "shiro@example.com" });
    assert.equal(failed.status, 400, `ログインコード: ${failed.status} ${failed.location}`);
    assert.match(failed.text, ENTERED_EMAIL_FAILED);
    assert.ok(!log.includes(password), "SMTP のパスワードをログに出さない");
  },
);

console.log(`\nすべての確認が通りました（${passed}件）`);
db.close();
stopDev();
process.exit(0);

// ローカルでの通し確認。使い方: npm test（型チェックのあとに実行する）
//
// - 別ポート（8788）・別の保存先（.wrangler/e2e）で wrangler dev を起動するので、
//   ふだんの npm run dev のデータには触れない。
// - メールは送らず（MAIL_TRANSPORT=console）、ログに出たコードを読み取る。
//   最後の 2 項目は、送信方法を変えて起動し直す。1 項目はメールの送り先を届かないアドレスにして、送れなかったときの
//   画面を確かめる。最後の 1 項目は、ここで起動する仮の SMTP サーバーにメールを送る（MAIL_TRANSPORT=smtp）。
// - 「10分たったセッション」は、ローカル D1 の SQLite ファイルを直接書き換えて作る。
// - パスキーは Playwright（Chromium）の仮想認証器で確かめる。Chromium がなければ最初に自動でダウンロードする。
import { spawn, spawnSync } from "node:child_process";
import { createServer } from "node:net";
import { DatabaseSync } from "node:sqlite";
import { readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createHash, randomBytes, randomUUID } from "node:crypto";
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

// ---------- メール（ログ）----------

/** ログに出たメール 1 通（MAIL_TRANSPORT=console） */
const MAIL_BLOCK = /\[mail\] to=(\S+)\n\[mail\] subject=([^\n]*)\n([\s\S]*?)(?=\n\[mail\]|\n\[wrangler|\n\S*\[\d|$)/g;
function mails(since = 0) {
  const out = [];
  for (const m of log.slice(since).matchAll(MAIL_BLOCK)) out.push({ to: m[1], subject: m[2], body: m[3] });
  return out;
}
/** メール（確認コードなどを出す送信方法の行）を除いたログ */
const logWithoutMails = (since) => log.slice(since).replace(MAIL_BLOCK, "");
async function waitMail(pred, since, timeout = 8000) {
  for (const end = Date.now() + timeout; Date.now() < end; await sleep(200)) {
    const found = mails(since).find(pred);
    if (found) return found;
  }
  throw new Error("メールがログに出ませんでした");
}
const codeOf = (mail) => mail.subject.match(/\d{6}/)[0];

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

/** Client が受けたすべての応答（状態コード・転送先・ヘッダー。本文は持たない）。情報漏えいの確認で使う */
const RESPONSES = [];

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
    RESPONSES.push({
      method,
      path,
      status: res.status,
      headers: [...res.headers],
      setCookie: res.headers.getSetCookie(),
    });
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
  /** 電話番号を登録・変更する（ログインから10分以内の状態で呼ぶ。確認コードは送らない） */
  async registerPhone(phone) {
    const done = await this.post("/phone/change", { phone });
    assert.equal(done.location, "/mypage?done=phone", done.text);
  }
  /** メールのコードで本人を確かめて、新規登録の画面（/signup）まで進む（会員はまだ作られない） */
  async startSignUp(email) {
    resetThrottle();
    const mark = log.length;
    const sent = await this.post("/login/email", { email });
    assert.equal(sent.location, "/login/email/code", sent.text);
    const mail = await waitMail((m) => m.to === email && /ログインコード/.test(m.subject), mark);
    const done = await this.post("/login/email/verify", { otp: codeOf(mail) });
    assert.equal(done.location, "/signup", done.text);
  }
  /** 新規登録の画面で、お名前と電話番号を入力して会員を作る */
  async signUp(familyName, givenName, familyNameKana, givenNameKana, phone) {
    const done = await this.post("/signup", { familyName, givenName, familyNameKana, givenNameKana, phone });
    assert.equal(done.location, "/mypage?done=registered", done.text);
  }
  /** メールアドレスで新規登録する */
  async signUpByEmail(email, familyName, givenName, familyNameKana, givenNameKana, phone) {
    await this.startSignUp(email);
    await this.signUp(familyName, givenName, familyNameKana, givenNameKana, phone);
  }
  /** すでにいる会員として、メールのコードでログインする */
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

// ---------- 入力欄（src/http/views/fields.ts）----------

/** 欄 id に、送ったときの誤りが出ているか（欄のそばの文・aria-invalid・上の一覧のリンク） */
function assertFieldError(html, id, message) {
  assert.match(html, /class="error-summary"[^>]*data-error-summary/, "上に誤りの一覧を出す");
  assert.ok(html.includes(`<li><a href="#${id}">${message}</a></li>`), `一覧に ${id} へのリンク: ${message}`);
  assert.ok(html.includes(`<p class="field-error" id="${id}-error">${message}</p>`), `欄のそばの文: ${message}`);
  assert.match(html, new RegExp(`<input id="${id}"[^>]*aria-invalid="true"`), `${id} の aria-invalid`);
}

/** 欄のヒント（Issue #91 の表） */
const HINT = {
  familyName: "例：山田",
  givenName: "例：太郎",
  familyNameKana: "例：ヤマダ。ひらがなで入力しても、カタカナに直します",
  givenNameKana: "例：タロウ。ひらがなで入力しても、カタカナに直します",
  email: "例：taro@example.com",
  phone: "例：09012345678（ハイフンなしの11桁。入れても取り除きます）",
  code: "メールに届いた6桁の数字",
};
const CODE_ATTRS = ['autocomplete="one-time-code"', 'inputmode="numeric"'];
const PHONE_ATTRS = ['type="tel"', 'autocomplete="tel-national"', 'inputmode="tel"'];

/** 姓・名・セイ・メイの欄（会員登録とお名前の変更） */
function assertNameFields(html) {
  assertField(html, "familyName", HINT.familyName, ['autocomplete="family-name"']);
  assertField(html, "givenName", HINT.givenName, ['autocomplete="given-name"']);
  assertField(html, "familyNameKana", HINT.familyNameKana);
  assertField(html, "givenNameKana", HINT.givenNameKana);
}

/** 欄 id の作り（必須・ヒント・aria-describedby・自動入力）と、その欄のフォームがブラウザ標準の検査を使わないこと */
function assertField(html, id, hint, attrs = []) {
  const form = html.match(new RegExp(`<form [^>]*>(?:(?!</form>)[\\s\\S])*?<input id="${id}"`))?.[0] ?? "";
  assert.match(form, /^<form [^>]*novalidate>/, `${id} のフォームはブラウザ標準の検査を使わない`);
  assert.match(
    html,
    new RegExp(`<label for="${id}">[^<]*<span class="req">必須</span></label>`),
    `${id} のラベルと必須`,
  );
  assert.ok(html.includes(`<p class="hint" id="${id}-hint">${hint}</p>`), `${id} のヒント: ${hint}`);
  const input = html.match(new RegExp(`<input id="${id}"[^>]*>`))?.[0] ?? "";
  assert.ok(input.includes(`aria-describedby="${id}-hint ${id}-error"`), `${id} の aria-describedby`);
  assert.ok(!/\srequired[\s>]/.test(input), `${id} に required を付けない`);
  for (const attr of attrs) assert.ok(input.includes(attr), `${id} の ${attr}`);
}

/** 電話番号がほかの会員のものだと知らせる案内に添える、お問い合わせ先（scripts/isolated-env.mjs の SUPPORT_URL） */
const SUPPORT_HELP =
  '<p class="field-help">心当たりが無い場合（番号を新しく契約したときなど）は、<a href="mailto:support@example.jp">お問い合わせください</a></p>';

/** 全角の数字にする（確認コードを全角で入力したときを確かめる） */
const fullWidth = (s) => s.replace(/[0-9]/g, (d) => String.fromCharCode(d.charCodeAt(0) + 0xfee0));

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
// 電話番号はハイフンなしの 11 桁で保存する（stored）
const PHONE_A = { input: "090-1111-2222", stored: "09011112222" };
const PHONE_A2 = { input: "０８０ ３３３３ ４４４４", stored: "08033334444" }; // 全角・空白入りでも受け付ける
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
  assert.equal(r.headers.get("referrer-policy"), "strict-origin-when-cross-origin", "URL をほかのサイトに渡さない");
  assert.equal(r.headers.get("cache-control"), "no-store");
  for (const label of ["LINEでログイン", "Googleでログイン", "メールアドレスでログイン", "顔・指紋でログイン"]) {
    assert.ok(r.text.includes(label), label);
  }
  assert.doesNotMatch(r.text, /電話番号|SMS/, "電話番号でのログインは出さない");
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
    // 新規登録の完了（会員とセッションを作る）は、画面の /signup からだけ呼ぶ
    "/signup/complete",
  ]) {
    const r = await anon.json(`/api/auth${path}`, {
      email: "a@example.com",
      familyName: "山田",
      givenName: "太郎",
      familyNameKana: "ヤマダ",
      givenNameKana: "タロウ",
      type: "sign-in",
      phoneNumber: "+819011112222",
      code: "123456",
    });
    assert.equal(r.status, 404, path);
  }
  assert.equal(userId("a@example.com"), undefined);
});

await step("電話番号でのログインと、SMS での本人確認は無い（404）", async () => {
  for (const path of ["/login/phone", "/login/phone/code"]) assert.equal((await anon.get(path)).status, 404, path);
  for (const path of [
    "/login/phone",
    "/login/phone/resend",
    "/login/phone/verify",
    "/reauth/phone",
    "/reauth/phone/verify",
  ]) {
    assert.equal((await anon.post(path, { phone: PHONE_A.input, otp: "123456" })).status, 404, path);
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
  assert.match(form.text, /taro@example\.com（確認済み）/);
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
  // 登録の途中の情報と Cookie は消え、同じ Cookie ではもう一度完了できない
  assert.equal(q('SELECT 1 FROM "verification" WHERE "identifier" LIKE ?', "signup:%").length, 0);
  assert.equal(A.cookies.has("signup"), false);
  const replay = new Client(UA.iphone);
  replay.cookies.set("signup", token);
  const again = await replay.post("/signup", {
    familyName: "山田",
    givenName: "太郎",
    familyNameKana: "ヤマダ",
    givenNameKana: "タロウ",
    phone: "090-1111-9999",
  });
  assert.equal(again.location, "/?error=signup_expired");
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
  assert.match(page.text, /href="\/phone\/change"/, "お客さま情報から電話番号を変えられる");
  const me = JSON.parse((await A.get("/api/me")).text);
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
  // 電話番号を登録したことは、伏せた番号でメールに知らせる。SMS は送らない
  const notice = await waitMail((m) => m.to === EMAIL && /電話番号を登録しました/.test(m.subject), mark);
  assert.match(notice.body, /電話番号：090\*{4}2222/);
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
  assertField(sent.text, "otp", HINT.code, CODE_ATTRS);
  const wrong = await A.post("/reauth/email/verify", { otp: codeOf(mail) === "000000" ? "111111" : "000000" });
  assert.equal(wrong.status, 400);
  assertFieldError(wrong.text, "otp", "コードが違います。もう一度入力してください。");
  assert.match(wrong.text, /<input id="otp"[^>]*value="(000000|111111)"/, "入力した内容は残す");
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
  const badEmail = await A.post("/email/change", { email: "new address@example.com" });
  assert.equal(badEmail.status, 400);
  assertFieldError(badEmail.text, "email", "メールアドレスは、taro@example.com のような形で入力してください。");
  const mark = log.length;
  const sent = await A.post("/email/change", { email: NEW_EMAIL });
  assert.equal(sent.location, "/email/change/code");
  const mail = await waitMail((m) => m.to === NEW_EMAIL, mark);
  assertFieldError(
    (await A.post("/email/change/verify", { otp: "abc" })).text,
    "otp",
    "確認コードは6桁の数字で入力してください。",
  );
  const done = await A.post("/email/change/verify", { otp: codeOf(mail) });
  assert.equal(done.location, "/mypage?done=email");
  const me = JSON.parse((await A.get("/api/me")).text);
  assert.equal(me.email, NEW_EMAIL);
  assert.equal(me.emailVerified, true);
  // 前のアドレスに知らせる（リンクなし。新しいアドレスは伏せる）
  const notice = await waitMail((m) => m.to === EMAIL && /メールアドレスを変更しました/.test(m.subject), mark);
  assert.match(notice.body, /日時：/);
  assert.match(notice.body, /新しいメールアドレス：ta\*+@example\.com/);
  assert.ok(!notice.body.includes(NEW_EMAIL), "新しいアドレスは伏せる");
  assert.match(notice.body, /ログイン画面の「メールアドレスが使えなくなった方」/);
  assert.match(notice.body, /お問い合わせください/);
  assert.doesNotMatch(notice.body, /https?:\/\/|mailto:/);
});

await step(
  "ログイン画面に「メールアドレスが使えなくなった方」を出し、案内のページでほかのログイン方法とお問い合わせ先を案内する",
  async () => {
    const LINK = '<a href="/help/recovery">メールアドレスが使えなくなった方</a>';
    assert.ok((await anon.get("/")).text.includes(LINK), "ログイン画面");
    assert.ok((await anon.get("/login/email")).text.includes(LINK), "メールアドレスでのログインの画面");
    assert.ok(!(await A.get("/email/change")).text.includes(LINK), "メールアドレスの変更の画面には出さない");
    const page = await anon.get("/help/recovery");
    assert.equal(page.status, 200);
    assert.match(page.text, /<h1>メールアドレスが使えなくなった方<\/h1>/);
    assert.match(page.text, /顔・指紋（パスキー）・LINE・Google/);
    assert.match(page.text, /マイページの「ログイン方法」で、メールアドレスの「変更」を押し/);
    assert.match(page.text, /<a href="mailto:support@example\.jp">お問い合わせ<\/a>ください/);
    assert.match(page.text, /電話番号はログインには使いません。ログインして、マイページで電話番号を変更してください。/);
  },
);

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
    assertFieldError(r.text, "phone", "携帯電話番号は、070・080・090 で始まる11桁の番号を入力してください。");
  }
  assert.match((await A.post("/phone/change", { phone: PHONE_A.input })).text, /今と同じ電話番号です/);
  const bad = await A.post("/profile", {
    familyName: "山田",
    givenName: " ",
    familyNameKana: "ヤマダ",
    givenNameKana: "Taro",
  });
  assert.equal(bad.status, 400);
  assertFieldError(bad.text, "givenName", "名を入力してください。");
  assertFieldError(bad.text, "givenNameKana", "メイはカタカナで入力してください。");
  for (const field of [{ familyName: "偽名" }, { familyNameKana: "ギメイ" }, { phoneNumber: "09099999999" }]) {
    await A.json("/api/auth/update-user", field);
  }
  const u = one('SELECT "familyName", "familyNameKana", "phoneNumber" FROM "user" WHERE "id" = ?', userId(NEW_EMAIL));
  assert.deepEqual({ ...u }, { familyName: "山田", familyNameKana: "ヤマダ", phoneNumber: PHONE_A.stored });
});

await step("電話番号を変える（確認コードは送らず、入力するだけ。登録のメールアドレスに知らせる）", async () => {
  const mark = log.length;
  const form = await A.get("/phone/change");
  assert.equal(form.status, 200);
  assertField(form.text, "phone", HINT.phone, PHONE_ATTRS);
  assert.ok(form.text.includes(`今の電話番号は ${PHONE_A.stored} です`));
  assert.doesNotMatch(form.text, /SMS|コードを送る/);
  await A.registerPhone(PHONE_A2.input);
  assert.equal(one('SELECT "phoneNumber" FROM "user" WHERE "id" = ?', userId(NEW_EMAIL)).phoneNumber, PHONE_A2.stored);
  assert.ok((await A.get("/mypage?done=phone")).text.includes(PHONE_A2.stored));
  const mail = await waitMail((m) => m.to === NEW_EMAIL && /電話番号を変更しました/.test(m.subject), mark);
  assert.match(mail.body, /電話番号：080\*{4}4444/);
  assert.doesNotMatch(log.slice(mark), /\[sms\]/);
});

await step("ほかの会員が登録している電話番号は受け付けず、その場で知らせる（前の会員からは外さない）", async () => {
  const J = new Client(UA.windows);
  await J.startSignUp(OTHER);
  const mark = log.length;
  const TAKEN =
    /この電話番号は、ほかの会員情報で登録されています。ご自身の別の会員情報で登録した場合は、そちらでログインしてください。/;
  const names = { familyName: "鈴木", givenName: "次郎", familyNameKana: "スズキ", givenNameKana: "ジロウ" };
  // 新規登録でも、電話番号の変更でも受け付けない
  const signup = await J.post("/signup", { ...names, phone: PHONE_A2.input });
  assert.equal(signup.status, 400);
  assert.match(signup.text, TAKEN);
  assert.ok(signup.text.includes(SUPPORT_HELP), "心当たりが無いときのお問い合わせ先を添える");
  assert.equal(userId(OTHER), undefined, "誤りがあれば会員を作らない");
  // 確かめる回数は、同じ IP アドレスから 1 時間に 30 回まで
  db.exec(`UPDATE "throttle" SET "count" = 30 WHERE "key" LIKE 'taken:ip:%'`);
  const limited = await J.post("/signup", { ...names, phone: "090-3333-1111" });
  assert.equal(limited.status, 400);
  assert.match(limited.text, /確認の回数の上限に達しました。/);
  assert.equal(userId(OTHER), undefined);
  db.exec(`DELETE FROM "throttle" WHERE "key" LIKE 'taken:ip:%'`);
  // ほかの番号なら登録できる
  await J.signUp("鈴木", "次郎", "スズキ", "ジロウ", "090-3333-1111");
  const mark2 = log.length;
  const change = await J.post("/phone/change", { phone: PHONE_A2.input });
  assert.equal(change.status, 400);
  assert.match(change.text, TAKEN);
  assert.ok(change.text.includes(SUPPORT_HELP), "電話番号の変更でも、お問い合わせ先を添える");
  assert.equal(one('SELECT "phoneNumber" FROM "user" WHERE "id" = ?', userId(OTHER)).phoneNumber, "09033331111");
  assert.equal(
    one('SELECT "phoneNumber" FROM "user" WHERE "id" = ?', userId(NEW_EMAIL)).phoneNumber,
    PHONE_A2.stored,
    "前の会員からは外さない",
  );
  await sleep(500);
  assert.equal(
    mails(mark).filter((m) => m.to === NEW_EMAIL && /電話番号/.test(m.subject)).length,
    0,
    "前の会員には知らせない",
  );
  assert.equal(mails(mark2).filter((m) => /電話番号/.test(m.subject)).length, 0, "受け付けなかった変更は知らせない");
  // 電話番号の変更でも、確かめる回数は同じ IP アドレスから 1 時間に 30 回まで
  db.exec(`UPDATE "throttle" SET "count" = 30 WHERE "key" LIKE 'taken:ip:%'`);
  const changeLimited = await J.post("/phone/change", { phone: "090-3333-2222" });
  assert.equal(changeLimited.status, 400);
  assert.match(changeLimited.text, /確認の回数の上限に達しました。/);
  assert.equal(one('SELECT "phoneNumber" FROM "user" WHERE "id" = ?', userId(OTHER)).phoneNumber, "09033331111");
  db.exec(`DELETE FROM "throttle" WHERE "key" LIKE 'taken:ip:%'`);
});

await step("本人確認の画面に SMS は出さない（メールのコードで確認する）", async () => {
  ageSessions(userId(NEW_EMAIL));
  assert.equal((await A.get("/profile")).location, "/reauth");
  const page = await A.get("/reauth");
  assert.doesNotMatch(page.text, /SMS/);
  assert.equal((await A.post("/reauth/phone")).status, 404);
  resetThrottle();
  const mark = log.length;
  assert.equal((await A.post("/reauth/email")).status, 200);
  const mail = await waitMail((m) => m.to === NEW_EMAIL && /ログインコード/.test(m.subject), mark);
  const done = await A.post("/reauth/email/verify", { otp: codeOf(mail) });
  assert.equal(done.location, "/reauth/done");
  assert.equal((await A.get("/reauth/done")).location, "/profile");
  assert.equal((await A.get("/profile")).status, 200);
});

await step("お名前の変更でセイ・メイも変えられ、カナの無い会員は次に開いたときに求められる", async () => {
  // 前の step の本人確認で、ログインから10分以内になっている
  const form = await A.get("/profile");
  assertNameFields(form.text);
  assert.match(form.text, /id="familyNameKana"[^>]*value="ヤマダ"/);
  const done = await A.post("/profile", {
    familyName: "山田",
    givenName: "太郎",
    familyNameKana: "ﾔﾏﾀﾞ",
    givenNameKana: "たろー",
  });
  assert.equal(done.location, "/mypage?done=profile");
  const uid = userId(NEW_EMAIL);
  const kana = one('SELECT "familyNameKana", "givenNameKana" FROM "user" WHERE "id" = ?', uid);
  assert.deepEqual({ ...kana }, { familyNameKana: "ヤマダ", givenNameKana: "タロー" });
  // 読みが無い会員（この変更より前に登録した会員など）は、マイページを開くと読みだけを求められる
  db.prepare('UPDATE "user" SET "familyNameKana" = NULL WHERE "id" = ?').run(uid);
  assert.equal((await A.get("/mypage")).location, "/onboarding");
  const onboarding = await A.get("/onboarding");
  assert.match(onboarding.text, /id="familyNameKana"/);
  assert.doesNotMatch(onboarding.text, /id="familyName"|id="phone"/, "登録済みの項目は入力させない");
  const fixed = await A.post("/onboarding", { familyNameKana: "やまだ", givenNameKana: "たろう" });
  assert.equal(fixed.location, "/mypage?done=registered");
  assert.equal((await A.get("/mypage")).status, 200);
});

let freshPhones = 0;
/** ほかの会員と重ならない電話番号 */
const freshPhone = () => `0702100${String(freshPhones++).padStart(4, "0")}`;

/**
 * LINE・Google から戻ったときと同じ登録の途中の情報を D1 に置き、それを指す Cookie を client に持たせる
 * （src/infra/social-signup.ts と同じ形。識別子は Better Auth が確かめたトークンから取ったものという想定）
 */
function plantSignUp(client, data) {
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
const counts = () => ["user", "account", "session"].map((t) => one(`SELECT count(*) AS "n" FROM "${t}"`).n);
const accountOf = (providerId, accountId) =>
  one('SELECT "userId" FROM "account" WHERE "providerId" = ? AND "accountId" = ?', providerId, accountId);

await step(
  "LINE で始めた新規登録: 戻った時点では会員を作らず、入力とメールのコードを確かめた時点で会員とログイン方法を作る",
  async () => {
    const L = new Client(UA.iphone);
    plantSignUp(L, { account: { providerId: "line", accountId: "U-line-1" } });
    const before = counts();
    // LINE・Google のコールバックは、会員を作らずに ?error=SIGNUP_REQUIRED でログイン画面に戻る。ログイン画面は /signup へ回す
    assert.equal((await L.get("/?error=SIGNUP_REQUIRED&error_description=SIGNUP_REQUIRED")).location, "/signup");
    const form = await L.get("/signup");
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
    const sent = await L.post("/signup", entered);
    assert.equal(sent.location, "/signup/verify");
    const page = await L.get("/signup/verify");
    assertField(page.text, "otp", HINT.code, CODE_ATTRS);
    assert.match(page.text, /に6桁のコードを送りました/);
    const mail = codeOf(await waitMail((m) => m.to === LINE_EMAIL && /ログインコード/.test(m.subject), mark));
    assert.deepEqual(counts(), before, "コードを確かめるまで会員を作らない");
    // 「入力した内容を直す」で戻ると前の入力が残り、送り先を変えずに送り直しても、新しいコードは送らない（届いたコードが使える）
    const mark2 = log.length;
    const back = await L.get("/signup");
    assert.match(back.text, /value="line\.user@example\.com"/, "前の入力を残す");
    assert.match(back.text, /id="phone"[^>]*value="07012340000"/, "入力した電話番号を残す");
    assert.equal((await L.post("/signup", entered)).location, "/signup/verify");
    await sleep(300);
    assert.equal(mails(mark2).length, 0, "送り直していない");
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
    const me = JSON.parse((await L.get("/api/me")).text);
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
    assert.equal(L.cookies.has("signup"), false);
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
    // 会員本人が、先にログインコードを受け取っている
    const member = new Client(UA.windows);
    const markMember = log.length;
    await member.post("/login/email", { email: takenEmail });
    const memberCode = codeOf(
      await waitMail((m) => m.to === takenEmail && /ログインコード/.test(m.subject), markMember),
    );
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
    await waitMail((m) => m.to === freeEmail && /ログインコード/.test(m.subject), mark);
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
    // 会員本人のログインコードは、新規登録の側で間違えても使える（作るだけのコードは、ログインのコードとは別に持つ）
    assert.equal((await member.post("/login/email/verify", { otp: memberCode })).location, "/mypage");
    assert.equal(one('SELECT "phoneNumber" FROM "user" WHERE "id" = ?', userId(takenEmail)).phoneNumber !== null, true);
  },
);

await step(
  "すでにいる会員で足りない項目があるときは、今のまま /onboarding で足りない項目だけを求める（登録をやめるは無い）",
  async () => {
    const M_EMAIL = "missing.phone@example.com";
    const M = new Client(UA.iphone);
    await M.signUpByEmail(M_EMAIL, "高橋", "花子", "タカハシ", "ハナコ", freshPhone());
    const uid = userId(M_EMAIL);
    // 電話番号が無くなった会員は、マイページを開くと /onboarding に回され、電話番号だけを求められる
    db.prepare('UPDATE "user" SET "phoneNumber" = NULL WHERE "id" = ?').run(uid);
    assert.equal((await M.get("/mypage")).location, "/onboarding");
    const form = await M.get("/onboarding");
    assertField(form.text, "phone", HINT.phone, PHONE_ATTRS);
    assert.doesNotMatch(form.text, /id="familyName"|id="email"/, "登録済みの項目は入力させない");
    assert.doesNotMatch(form.text, /登録をやめる/);
    assert.equal((await M.post("/onboarding/cancel")).status, 404, "登録をやめる（会員情報の削除）は無い");
    assert.ok(userId(M_EMAIL));
    // ほかの会員の電話番号は、会員登録（/onboarding）でも受け付けない
    const othersPhone = one('SELECT "phoneNumber" FROM "user" WHERE "id" = ?', userId(NEW_EMAIL)).phoneNumber;
    resetThrottle();
    const takenPhone = await M.post("/onboarding", { phone: othersPhone });
    assert.equal(takenPhone.status, 400);
    assertFieldError(
      takenPhone.text,
      "phone",
      "この電話番号は、ほかの会員情報で登録されています。ご自身の別の会員情報で登録した場合は、そちらでログインしてください。",
    );
    assert.ok(takenPhone.text.includes(SUPPORT_HELP), "会員登録でも、お問い合わせ先を添える");
    assert.equal(one('SELECT "phoneNumber" FROM "user" WHERE "id" = ?', uid).phoneNumber, null);
    const fixed = await M.post("/onboarding", { phone: freshPhone() });
    assert.equal(fixed.location, "/mypage?done=registered");
    assert.equal((await M.get("/mypage")).status, 200);
    // お名前の無い会員で、Google の ID トークンが保存されていれば、そのお名前を下書きとして入れる（以前に作られた会員）
    db.prepare('UPDATE "user" SET "familyName" = NULL, "givenName" = NULL WHERE "id" = ?').run(uid);
    const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
    const idToken = `${b64({ alg: "none" })}.${b64({ family_name: "高橋", given_name: "花子", email: M_EMAIL })}.x`;
    const now = new Date().toISOString();
    db.prepare(
      'INSERT INTO "account" ("id", "accountId", "providerId", "userId", "idToken", "createdAt", "updatedAt") VALUES (?, ?, ?, ?, ?, ?, ?)',
    ).run(randomUUID(), "google-sub-old", "google", uid, idToken, now, now);
    const named = await M.get("/onboarding");
    assert.match(named.text, /Google に登録されたお名前を入れています/);
    assert.match(named.text, /id="familyName"[^>]*value="高橋"/);
    assert.match(named.text, /id="givenName"[^>]*value="花子"/);
  },
);

/** 以前に登録した LINE の会員（内部用アドレスのまま、お名前・カナ・電話番号が無い）。メールアドレスで新規登録してから書き換えて作る */
async function oldLineMember(tmpEmail) {
  const client = new Client(UA.iphone);
  await client.signUpByEmail(tmpEmail, "仮", "仮", "カリ", "カリ", freshPhone());
  db.prepare(
    'UPDATE "user" SET "email" = ?, "emailVerified" = 0, "name" = \'\', "familyName" = NULL, "givenName" = NULL, "familyNameKana" = NULL, "givenNameKana" = NULL, "phoneNumber" = NULL WHERE "email" = ?',
  ).run(`line-${randomUUID()}@noemail.invalid`, tmpEmail);
  return client;
}

await step(
  "以前に登録した LINE の会員（内部用アドレスのまま）は、/onboarding で足りない項目を入力し、メールのコードを入力する",
  async () => {
    const L = await oldLineMember("line-old1@example.com");
    const uid = one(
      'SELECT "id" FROM "user" WHERE "email" LIKE ? ORDER BY "createdAt" DESC',
      "line-%@noemail.invalid",
    ).id;
    assert.equal((await L.get("/mypage")).location, "/onboarding");
    const form = await L.get("/onboarding");
    for (const id of ["familyName", "givenName", "familyNameKana", "givenNameKana", "email", "phone"]) {
      assert.match(form.text, new RegExp(`id="${id}"`), id);
    }
    assert.doesNotMatch(form.text, /登録をやめる/);
    const names = { familyName: "鈴木", givenName: "一郎", familyNameKana: "すずき", givenNameKana: "イチロウ" };
    resetThrottle();
    // ほかの会員のメールアドレスは、その場で知らせて何も保存しない（すでにいる会員の登録。新規登録とは別）
    const taken = await L.post("/onboarding", { ...names, email: NEW_EMAIL, phone: "070-1234-0001" });
    assert.equal(taken.status, 400);
    // メールアドレスと電話番号の両方を確かめても、回数は 1 回と数える（合わせて 1 時間に 30 回まで）
    assert.equal(one('SELECT "count" FROM "throttle" WHERE "key" LIKE ?', "taken:ip:%").count, 1);
    assert.match(taken.text, /このメールアドレスは、すでに別の会員情報で使われています。/);
    // ほかの会員のものかを確かめる回数は、メールアドレスでも同じ IP アドレスから 1 時間に 30 回まで
    db.exec(`UPDATE "throttle" SET "count" = 30 WHERE "key" LIKE 'taken:ip:%'`);
    const limited = await L.post("/onboarding", {
      ...names,
      email: "line.limited@example.com",
      phone: "070-1234-0001",
    });
    assert.equal(limited.status, 400);
    assertFieldError(
      limited.text,
      "email",
      limited.text.match(/確認の回数の上限に達しました。[^<]*/)?.[0] ?? "上限の文が無い",
    );
    db.exec(`DELETE FROM "throttle" WHERE "key" LIKE 'taken:ip:%'`);
    assert.equal(
      one('SELECT "familyName" FROM "user" WHERE "id" = ?', uid).familyName,
      null,
      "誤りがあれば何も保存しない",
    );
    const mark = log.length;
    const OLD_LINE_EMAIL = "line.old@example.com";
    const sent = await L.post("/onboarding", { ...names, email: OLD_LINE_EMAIL, phone: "070-1234-0001" });
    assert.equal(sent.location, "/onboarding/verify");
    const page = await L.get("/onboarding/verify");
    assertField(page.text, "emailOtp", HINT.code, CODE_ATTRS);
    const mail = codeOf(await waitMail((m) => m.to === OLD_LINE_EMAIL, mark));
    // お名前は入力した時点で登録し、電話番号はメールのコードを確かめるまで登録しない
    const partial = JSON.parse((await L.get("/api/me")).text);
    assert.deepEqual([partial.familyName, partial.phoneNumber], ["鈴木", null]);
    // 「入力した内容を直す」で戻って、送り先を変えずに送り直しても、新しいコードは送らない
    const mark2 = log.length;
    const back = await L.get("/onboarding");
    assert.match(back.text, /value="line\.old@example\.com"/, "前の入力を残す");
    assert.equal(
      (await L.post("/onboarding", { email: OLD_LINE_EMAIL, phone: "070-1234-0001" })).location,
      "/onboarding/verify",
    );
    await sleep(300);
    assert.equal(mails(mark2).length, 0, "送り直していない");
    const wrong = await L.post("/onboarding/verify", { emailOtp: mail === "000000" ? "111111" : "000000" });
    assert.equal(wrong.status, 400);
    assertFieldError(wrong.text, "emailOtp", "コードが違います。もう一度入力してください。");
    assert.match(wrong.text, /<input id="emailOtp"[^>]*value="(000000|111111)"/, "入力した内容は残す");
    const short = await L.post("/onboarding/verify", { emailOtp: "１２３" });
    assertFieldError(short.text, "emailOtp", "メールのコードは6桁の数字で入力してください。");
    assert.match(short.text, /<input id="emailOtp"[^>]*value="123"/, "整形して残す");
    // 入力のあとに、ほかの会員が同じ番号を登録したときは、コードを使う前に、ページの上でお問い合わせ先を添えて知らせる
    const holder = userId("missing.phone@example.com");
    const holderPhone = one('SELECT "phoneNumber" FROM "user" WHERE "id" = ?', holder).phoneNumber;
    db.prepare('UPDATE "user" SET "phoneNumber" = ? WHERE "id" = ?').run("07012340001", holder);
    const raced = await L.post("/onboarding/verify", { emailOtp: mail });
    assert.equal(raced.status, 400);
    assert.ok(
      raced.text.includes(
        '心当たりが無い場合（番号を新しく契約したときなど）は、<a href="mailto:support@example.jp">お問い合わせください</a></li>',
      ),
      "ページの上の誤りにも、お問い合わせ先を添える",
    );
    db.prepare('UPDATE "user" SET "phoneNumber" = ? WHERE "id" = ?').run(holderPhone, holder);
    assert.equal((await L.post("/onboarding/verify", { emailOtp: mail })).location, "/mypage?done=registered");
    const me = JSON.parse((await L.get("/api/me")).text);
    assert.deepEqual(
      [me.email, me.emailVerified, me.phoneNumber, me.familyNameKana, me.onboarded],
      [OLD_LINE_EMAIL, true, "07012340001", "スズキ", true],
    );
  },
);

await step(
  "Google で始めた新規登録: 戻った時点では会員を作らず、お名前を下書きに入れ、入力を送った時点で会員とログイン方法を作る",
  async () => {
    const G = new Client(UA.iphone);
    const G_EMAIL = "google.user@example.com";
    plantSignUp(G, {
      account: { providerId: "google", accountId: "google-sub-2" },
      email: G_EMAIL,
      draft: { familyName: "高橋", givenName: "花子" },
    });
    const before = counts();
    const form = await G.get("/signup");
    assert.match(form.text, /Google に登録されたお名前を入れています/);
    assert.match(form.text, /id="familyName"[^>]*value="高橋"/);
    assert.match(form.text, /id="givenName"[^>]*value="花子"/);
    assert.match(
      form.text,
      /id="familyNameKana"[^>]*value=""/,
      "読みは Google から受け取らないので、本人に入力してもらう",
    );
    assert.doesNotMatch(form.text, /id="email"/, "Google が確認済みと返したメールアドレスは入力させない");
    assert.ok(form.text.includes(`${G_EMAIL}（確認済み）`));
    // フォームに識別子を足して送っても使わない（識別子は、Better Auth が確かめたトークンから取ったものだけ）
    const done = await G.post("/signup", {
      familyName: "高橋",
      givenName: "花子",
      familyNameKana: "たかはし",
      givenNameKana: "はなこ",
      phone: freshPhone(),
      accountId: "attacker-sub",
      providerId: "line",
    });
    assert.equal(done.location, "/mypage?done=registered");
    const uid = userId(G_EMAIL);
    assert.equal(accountOf("google", "google-sub-2").userId, uid);
    assert.equal(accountOf("google", "attacker-sub"), undefined);
    assert.equal(accountOf("line", "attacker-sub"), undefined);
    assert.deepEqual(counts(), [before[0] + 1, before[1] + 1, before[2] + 1]);
    const me = JSON.parse((await G.get("/api/me")).text);
    assert.deepEqual([me.emailVerified, me.familyNameKana, me.onboarded], [true, "タカハシ", true]);
    // 登録した端末として記録し、新しい端末の通知は送らない
    assert.equal(q('SELECT "notifiedAt" FROM "knownDevice" WHERE "userId" = ?', uid)[0].notifiedAt, null);
  },
);

await step(
  "登録の完了の時点で、同じ LINE・Google のアカウントの会員がすでにあれば、会員を作らずに知らせる",
  async () => {
    const first = new Client(UA.iphone);
    const late = new Client(UA.windows);
    const account = { providerId: "google", accountId: "google-sub-race" };
    plantSignUp(first, { account, email: "race.first@example.com" });
    plantSignUp(late, { account, email: "race.late@example.com" });
    const names = { familyName: "佐藤", givenName: "次郎", familyNameKana: "サトウ", givenNameKana: "ジロウ" };
    assert.equal((await first.post("/signup", { ...names, phone: freshPhone() })).location, "/mypage?done=registered");
    const before = counts();
    const r = await late.post("/signup", { ...names, phone: freshPhone() });
    assert.equal(r.location, "/?error=signup_account_registered");
    assert.deepEqual(counts(), before, "会員を作らない");
    assert.equal(userId("race.late@example.com"), undefined);
    assert.equal(late.cookies.has("signup"), false, "使えない登録の途中の情報は消す");
    assert.match(
      (await late.get("/?error=signup_account_registered")).text,
      /このアカウントは、すでに会員登録されています/,
    );
    // 同じアカウントを 2 つの会員に付けることは、D1 の一意の索引も止める（同時に送ったとき）
    assert.throws(() =>
      db
        .prepare(
          'INSERT INTO "account" ("id", "accountId", "providerId", "userId", "createdAt", "updatedAt") VALUES (?, ?, ?, ?, ?, ?)',
        )
        .run(
          randomUUID(),
          "google-sub-race",
          "google",
          userId(NEW_EMAIL),
          new Date().toISOString(),
          new Date().toISOString(),
        ),
    );
  },
);

await step(
  "LINE の新規登録で、コードを確かめるあいだに同じメールアドレスの会員ができたら、ログインさせずに知らせる",
  async () => {
    const names = { familyName: "田中", givenName: "三郎", familyNameKana: "タナカ", givenNameKana: "サブロウ" };
    const L = new Client(UA.iphone);
    plantSignUp(L, { account: { providerId: "line", accountId: "U-line-race" } });
    const RACE_EMAIL = "line.race@example.com";
    resetThrottle();
    const mark = log.length;
    assert.equal(
      (await L.post("/signup", { ...names, email: RACE_EMAIL, phone: freshPhone() })).location,
      "/signup/verify",
    );
    const code = codeOf(await waitMail((m) => m.to === RACE_EMAIL && /ログインコード/.test(m.subject), mark));
    // そのあいだに、同じアドレスで Google から登録が済む（ほかの画面で登録したときなど。メールのコードは使わない）
    const G = new Client(UA.windows);
    plantSignUp(G, { account: { providerId: "google", accountId: "google-sub-race-email" }, email: RACE_EMAIL });
    assert.equal((await G.post("/signup", { ...names, phone: freshPhone() })).location, "/mypage?done=registered");
    const uid = userId(RACE_EMAIL);
    const sessions = () => q('SELECT 1 FROM "session" WHERE "userId" = ?', uid).length;
    const before = sessions();
    const r = await L.post("/signup/verify", { otp: code });
    assert.equal(r.location, "/?error=signup_registered");
    assert.equal(sessions(), before, "確かめたときにできたログイン状態は消す");
    assert.equal((await L.get("/api/me")).status, 401);
    assert.equal(accountOf("line", "U-line-race"), undefined, "LINE のログイン方法は付けない");
    assert.equal(L.cookies.has("signup"), false);
  },
);

await step(
  "LINE の新規登録で、コードを確かめたあとに電話番号がほかの会員のものだと分かったら、番号を直せばコードを入れ直さずに登録できる",
  async () => {
    const names = { familyName: "田中", givenName: "四郎", familyNameKana: "タナカ", givenNameKana: "シロウ" };
    const L = new Client(UA.iphone);
    plantSignUp(L, { account: { providerId: "line", accountId: "U-line-phone" } });
    const PHONE_EMAIL = "line.phone@example.com";
    const phone = freshPhone();
    resetThrottle();
    const mark = log.length;
    assert.equal((await L.post("/signup", { ...names, email: PHONE_EMAIL, phone })).location, "/signup/verify");
    const code = codeOf(await waitMail((m) => m.to === PHONE_EMAIL && /ログインコード/.test(m.subject), mark));
    // そのあいだに、ほかの会員がその番号を登録する
    db.prepare('UPDATE "user" SET "phoneNumber" = ? WHERE "email" = ?').run(phone, "google.user@example.com");
    const r = await L.post("/signup/verify", { otp: code });
    assert.equal(r.status, 400);
    assertFieldError(
      r.text,
      "phone",
      "この電話番号は、ほかの会員情報で登録されています。ご自身の別の会員情報で登録した場合は、そちらでログインしてください。",
    );
    assert.ok(r.text.includes(`${PHONE_EMAIL}（確認済み）`), "確かめたメールアドレスは残す");
    assert.ok(r.text.includes(SUPPORT_HELP), "お問い合わせ先を添える");
    assert.doesNotMatch(r.text, /id="email"/);
    const done = await L.post("/signup", { ...names, phone: freshPhone() });
    assert.equal(done.location, "/mypage?done=registered");
    assert.equal(JSON.parse((await L.get("/api/me")).text).email, PHONE_EMAIL);
    assert.equal(accountOf("line", "U-line-phone").userId, userId(PHONE_EMAIL));
  },
);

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
  const withGoogle = await A.get("/mypage");
  assert.match(withGoogle.text, /href="\/unlink\/google"/);
  assert.doesNotMatch(
    withGoogle.text,
    /メールアドレスが使えなくなったときのために/,
    "ほかのログイン方法があれば勧めない",
  );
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

await step(
  "入力欄は、離れたときに整形して確かめ、直すとすぐ消す。JavaScript が無くても同じ文を出す（Playwright）",
  async () => {
    const browser = await chromium.launch();
    try {
      /** context でメールのコードを確かめて、新規登録の画面まで進む（フォームの送信だけを使う） */
      const toSignUp = async (context, email) => {
        const page = await context.newPage();
        resetThrottle();
        const mark = log.length;
        await page.goto(`${B}/login/email`);
        await page.fill("#email", email);
        await page.click("text=コードを送る");
        await page.waitForURL(`${B}/login/email/code`);
        await page.fill("#otp", codeOf(await waitMail((m) => m.to === email, mark)));
        await page.click("text=確認する");
        await page.waitForURL(`${B}/signup`);
        return page;
      };

      const context = await browser.newContext({ locale: "ja-JP" });
      const page = await toSignUp(context, "ui.check@example.com");
      const problems = [];
      page.on("console", (m) => m.type() === "error" && problems.push(m.text()));
      page.on("pageerror", (e) => problems.push(String(e)));
      const errorOf = (id) => page.locator(`#${id}-error`);

      // ひらがなは、欄を離れるとカタカナに直る
      await page.fill("#familyNameKana", "やまだ");
      await page.press("#familyNameKana", "Tab");
      assert.equal(await page.inputValue("#familyNameKana"), "ヤマダ");
      assert.equal(await errorOf("familyNameKana").isHidden(), true);
      // ハイフンつきの電話番号は、欄を離れるとハイフンなしになる
      await page.fill("#phone", "０９０-１２３４-５６７８");
      await page.press("#phone", "Tab");
      assert.equal(await page.inputValue("#phone"), "09012345678");
      // 入力の途中では誤りを出さない
      await page.fill("#givenNameKana", "山");
      assert.equal(await errorOf("givenNameKana").isHidden(), true, "欄を離れるまで出さない");
      // 欄を離れると誤りを出し、直すとすぐ消す
      await page.press("#givenNameKana", "Tab");
      assert.equal(await errorOf("givenNameKana").textContent(), "メイはカタカナで入力してください。");
      assert.equal(await page.getAttribute("#givenNameKana", "aria-invalid"), "true");
      await page.fill("#givenNameKana", "たろう");
      assert.equal(await errorOf("givenNameKana").isHidden(), true, "直したらすぐ消す");
      assert.equal(await page.getAttribute("#givenNameKana", "aria-invalid"), null);
      // 何も入れていない欄は、離れても誤りを出さない
      await page.focus("#familyName");
      await page.press("#familyName", "Tab");
      assert.equal(await errorOf("familyName").isHidden(), true);
      // ここまでスクリプトが動いて、ブラウザのエラー（CSP 違反を含む）がない。この先の送信は、誤りがあるので
      // 400 で応答し、ブラウザはそれを「読み込みの失敗」として記録するため、ここで確かめる
      assert.equal(problems.join("\n"), "", "ブラウザのエラーがない");
      // 送ると（ボタンは止めない）、サーバーが確かめ、上の誤りの一覧にフォーカスを移す
      await page.click("button[type=submit]");
      await page.waitForSelector(".error-summary");
      assert.equal(await page.evaluate(() => document.activeElement?.classList.contains("error-summary")), true);
      assert.equal(await page.locator(".error-summary a[href='#familyName']").textContent(), "姓を入力してください。");
      // サーバーだけが分かる誤り（ほかの会員の番号）は、欄を離れても値を変えるまで残る
      await page.fill("#familyName", "山田");
      await page.fill("#givenName", "太郎");
      await page.fill("#givenNameKana", "タロウ");
      await page.fill("#phone", PHONE_A2.stored);
      await page.click("button[type=submit]");
      await page.waitForSelector(".error-summary a[href='#phone']");
      await page.focus("#phone");
      await page.press("#phone", "Tab");
      assert.match((await errorOf("phone").textContent()) ?? "", /ほかの会員情報で登録されています/);
      assert.equal(await page.getAttribute("#phone", "aria-invalid"), "true");
      await page.fill("#phone", "07012349999");
      assert.equal(await errorOf("phone").isHidden(), true, "番号を変えたら消す");
      await context.close();

      // JavaScript が無くても、送るとサーバーが同じ整形と検査をして、同じ文を出す
      const noJs = await browser.newContext({ locale: "ja-JP", javaScriptEnabled: false });
      const plain = await toSignUp(noJs, "ui.nojs@example.com");
      await plain.fill("#familyName", "山田");
      await plain.fill("#givenName", "太郎");
      await plain.fill("#familyNameKana", "やまだ");
      await plain.fill("#givenNameKana", "山");
      await plain.fill("#phone", "090-1234-5678");
      await plain.click("button[type=submit]");
      await plain.waitForSelector(".error-summary");
      assert.equal(await plain.locator("#givenNameKana-error").textContent(), "メイはカタカナで入力してください。");
      assert.equal(await plain.inputValue("#familyNameKana"), "ヤマダ", "サーバーも同じく直して戻す");
      assert.equal(await plain.inputValue("#phone"), "09012345678");
      await noJs.close();
    } finally {
      await browser.close();
    }
  },
);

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
    await page.waitForURL(`${B}/signup`);
    await page.fill("#familyName", "佐藤");
    await page.fill("#givenName", "花子");
    await page.fill("#familyNameKana", "さとう");
    await page.fill("#givenNameKana", "はなこ");
    await page.fill("#phone", "090-5555-6666");
    await page.click("text=登録する");
    await page.waitForURL(`${B}/mypage?done=registered`);

    // 完了の案内にも同じ文があるので、ボタン（リンク）を選ぶ
    await page.click("a[href='/passkeys/add']");
    await page.waitForURL(`${B}/passkeys/add`);
    await page.click("text=この端末に保存する");
    await page.waitForURL(`${B}/mypage?done=passkey`);
    assert.equal(
      await page.locator("text=メールアドレスが使えなくなったときのために").count(),
      0,
      "パスキーがあれば勧めない",
    );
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
  assert.equal(login.status, 400, `ログインコード: ${login.status} ${login.location}`);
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
  assert.equal((await F.get("/profile")).location, "/reauth");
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

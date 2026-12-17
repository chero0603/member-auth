// e2e の共通の部品（メールの読み取り、仮の SMTP サーバー、HTTP の部品、入力欄の確かめ、step、項目で使い回す端末とアドレス）
import { setTimeout as sleep } from "node:timers/promises";
import { createServer } from "node:net";
import assert from "node:assert/strict";
import { B, log, resetThrottle } from "./harness.mjs";

// ---------- メール（ログ）----------

/** ログに出たメール 1 通（MAIL_TRANSPORT=console） */
const MAIL_BLOCK = /\[mail\] to=(\S+)\n\[mail\] subject=([^\n]*)\n([\s\S]*?)(?=\n\[mail\]|\n\[wrangler|\n\S*\[\d|$)/g;
export function mails(since = 0) {
  const out = [];
  for (const m of log.slice(since).matchAll(MAIL_BLOCK)) out.push({ to: m[1], subject: m[2], body: m[3] });
  return out;
}
/** メール（確認コードなどを出す送信方法の行）を除いたログ */
export const logWithoutMails = (since) => log.slice(since).replace(MAIL_BLOCK, "");
export async function waitMail(pred, since, timeout = 8000) {
  for (const end = Date.now() + timeout; Date.now() < end; await sleep(200)) {
    const found = mails(since).find(pred);
    if (found) return found;
  }
  throw new Error("メールがログに出ませんでした");
}
export const codeOf = (mail) => mail.subject.match(/\d{6}/)[0];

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
export async function startSmtpServer(password) {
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

export const UA = {
  iphone:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
  windows:
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36",
};

/** Client が受けたすべての応答（状態コード・転送先・ヘッダー。本文は持たない）。情報漏えいの確認で使う */
export const RESPONSES = [];

export class Client {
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
  async req(method, path, { form, json, multipart } = {}) {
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
    if (multipart) body = multipart; // content-type（境界の文字列つき）は fetch が付ける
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
  /** ファイルを送る（JavaScript の無いブラウザーと同じ multipart/form-data。files は { 欄の名前: { bytes, name, type } }） */
  upload(path, files) {
    const multipart = new FormData();
    for (const [field, f] of Object.entries(files))
      multipart.set(field, typeof f === "string" ? f : new File([f.bytes], f.name, { type: f.type }));
    return this.req("POST", path, { multipart });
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
export function assertFieldError(html, id, message) {
  assert.match(html, /class="error-summary"[^>]*data-error-summary/, "上に誤りの一覧を出す");
  assert.ok(html.includes(`<li><a href="#${id}">${message}</a></li>`), `一覧に ${id} へのリンク: ${message}`);
  assert.ok(html.includes(`<p class="field-error" id="${id}-error">${message}</p>`), `欄のそばの文: ${message}`);
  assert.match(html, new RegExp(`<input id="${id}"[^>]*aria-invalid="true"`), `${id} の aria-invalid`);
}

/** 欄のヒント（Issue #91 の表） */
export const HINT = {
  familyName: "例：山田",
  givenName: "例：太郎",
  familyNameKana: "例：ヤマダ。ひらがなで入力しても、カタカナに直します",
  givenNameKana: "例：タロウ。ひらがなで入力しても、カタカナに直します",
  email: "例：taro@example.com",
  phone: "例：09012345678（ハイフンなしの11桁。入れても取り除きます）",
  code: "メールに届いた6桁の数字",
};
export const CODE_ATTRS = ['autocomplete="one-time-code"', 'inputmode="numeric"'];
export const PHONE_ATTRS = ['type="tel"', 'autocomplete="tel-national"', 'inputmode="tel"'];

/** 姓・名・セイ・メイの欄（会員登録とお名前の変更） */
export function assertNameFields(html) {
  assertField(html, "familyName", HINT.familyName, ['autocomplete="family-name"']);
  assertField(html, "givenName", HINT.givenName, ['autocomplete="given-name"']);
  assertField(html, "familyNameKana", HINT.familyNameKana);
  assertField(html, "givenNameKana", HINT.givenNameKana);
}

/** 欄 id の作り（必須・ヒント・aria-describedby・自動入力）と、その欄のフォームがブラウザ標準の検査を使わないこと */
export function assertField(html, id, hint, attrs = []) {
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
export const SUPPORT_HELP =
  '<p class="field-help">心当たりが無い場合（番号を新しく契約したときなど）は、<a href="mailto:support@example.jp">お問い合わせください</a></p>';

/** 全角の数字にする（確認コードを全角で入力したときを確かめる） */
export const fullWidth = (s) => s.replace(/[0-9]/g, (d) => String.fromCharCode(d.charCodeAt(0) + 0xfee0));

// ---------- 確認の実行 ----------

export let passed = 0;
export async function step(name, fn) {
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

export const EMAIL = "taro@example.com";
export const NEW_EMAIL = "taro.new@example.com";
export const OTHER = "jiro@example.com";
// 電話番号はハイフンなしの 11 桁で保存する（stored）
export const PHONE_A = { input: "090-1111-2222", stored: "09011112222" };
export const PHONE_A2 = { input: "０８０ ３３３３ ４４４４", stored: "08033334444" }; // 全角・空白入りでも受け付ける
export const A = new Client(UA.iphone); // 端末A（iPhone）
export const Bdev = new Client(UA.windows); // 端末B（Windows）
export const anon = new Client(UA.iphone);

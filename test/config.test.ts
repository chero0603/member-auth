// 環境変数の検査（src/config.ts の loadBindings）。D1 は受け取って渡すだけなので、使われたら失敗させる
import assert from "node:assert/strict";
import { test } from "node:test";
import { z } from "zod";
import { loadBindings } from "../src/config.ts";
import type { Env } from "../src/env.ts";

const unused = () => {
  throw new Error("loadBindings は D1 を使わない");
};
const DB: D1Database = { prepare: unused, batch: unused, exec: unused, withSession: unused, dump: unused };
// R2 と Images も受け取って渡すだけ（何も呼ばない）
const ICONS = z.custom<R2Bucket>().parse({});
const IMAGES = z.custom<ImagesBinding>().parse({});

const PROD = "https://member.example.jp";
const REQUIRED: Env = {
  DB,
  ICONS,
  IMAGES,
  APP_NAME: "テスト会員",
  BASE_URL: PROD,
  BETTER_AUTH_SECRET: "auth-secret-value",
};

/** 必須の項目に env を足して読む。url はリクエストの URL（既定は BASE_URL） */
function load(env: Partial<Env>, url = `${env.BASE_URL ?? PROD}/`) {
  const r = loadBindings(new Request(url), { ...REQUIRED, ...env });
  if (!r.ok) throw new Error(r.error);
  return r.bindings;
}

const SES = {
  MAIL_TRANSPORT: "ses",
  MAIL_FROM: "no-reply@example.jp",
  SES_REGION: "ap-northeast-1",
  SES_ACCESS_KEY_ID: "ses-key-id",
  SES_SECRET_ACCESS_KEY: "ses-secret-value",
};

test("必須の項目だけなら、送信方法・LINE・Google・Turnstile を使わずに動く", () => {
  const b = load({});
  assert.equal(b.DB, DB);
  assert.deepEqual(b.config, {
    appName: "テスト会員",
    baseUrl: PROD,
    secure: true,
    termsUrl: undefined,
    privacyUrl: undefined,
    supportUrl: undefined,
    mail: { transport: "off" },
    turnstileSiteKey: undefined,
    providers: { line: false, google: false },
  });
  assert.deepEqual(b.secrets, {
    authSecret: "auth-secret-value",
    line: undefined,
    google: undefined,
    ses: undefined,
    smtp: undefined,
    turnstileSecretKey: undefined,
  });
});

test("コードをターミナルに出す送信方法（console）は、BASE_URL が localhost のときだけ使う", () => {
  const consoleEnv = { MAIL_TRANSPORT: "console" };
  for (const BASE_URL of ["http://localhost:8787", "http://127.0.0.1:8787"]) {
    const { config } = load({ ...consoleEnv, BASE_URL });
    assert.deepEqual(config.mail, { transport: "console" }, BASE_URL);
    assert.equal(config.secure, false);
  }
  // BASE_URL そのものが LAN のアドレスや *.local のときも使わない（社内の検証サーバーなどでコードがログに出ないように）
  for (const BASE_URL of [
    PROD,
    "http://member.example.jp",
    "http://localhost.example.jp",
    "http://192.168.1.10:8787",
    "http://10.0.0.5:8787",
    "http://172.16.0.5:8787",
    "https://member.local",
    "http://mac.local:8787",
  ]) {
    const { config } = load({ ...consoleEnv, BASE_URL });
    assert.deepEqual(config.mail, { transport: "off" }, BASE_URL);
  }
});

test("BASE_URL が localhost のときだけ、LAN のアドレスで来たリクエストもそのアドレスで開発用として扱う", () => {
  const consoleEnv = { MAIL_TRANSPORT: "console" };
  const dev = load({ ...consoleEnv, BASE_URL: "http://localhost:8787" }, "http://192.168.1.10:8787/login");
  assert.equal(dev.config.baseUrl, "http://192.168.1.10:8787");
  assert.equal(dev.config.mail.transport, "console");

  const prod = load(consoleEnv, "http://192.168.1.10:8787/login");
  assert.equal(prod.config.baseUrl, PROD, "本番の BASE_URL は、リクエストの宛先で変わらない");
  assert.equal(prod.config.mail.transport, "off");
});

test("SES は、送信元・リージョン・鍵の 2 つがそろったときだけ使う", () => {
  const b = load(SES);
  assert.deepEqual(b.config.mail, { transport: "ses", region: "ap-northeast-1", from: "no-reply@example.jp" });
  assert.deepEqual(b.secrets.ses, { accessKeyId: "ses-key-id", secretAccessKey: "ses-secret-value" });
  assert.ok(!JSON.stringify(b.config).includes("ses-secret-value"), "鍵は秘密の側にだけ置く");

  for (const key of ["MAIL_FROM", "SES_REGION", "SES_ACCESS_KEY_ID", "SES_SECRET_ACCESS_KEY"] as const) {
    assert.equal(load({ ...SES, [key]: "" }).config.mail.transport, "off", `${key} が空`);
  }
  for (const key of ["SES_ACCESS_KEY_ID", "SES_SECRET_ACCESS_KEY"] as const) {
    assert.equal(load({ ...SES, [key]: "" }).secrets.ses, undefined, `${key} が空なら、鍵を秘密の側にも置かない`);
  }
  assert.equal(load({ ...SES, MAIL_TRANSPORT: "sendgrid" }).config.mail.transport, "off", "知らない送信方法");
});

const SMTP = {
  MAIL_TRANSPORT: "smtp",
  MAIL_FROM: "no-reply@example.jp",
  SMTP_HOST: "sv1234.example-server.jp",
  SMTP_PORT: "465",
  SMTP_USER: "no-reply@example.jp",
  SMTP_PASSWORD: "smtp-secret-value",
};

test("SMTP は、送信元・ホスト・ポート・ユーザー・パスワードがそろったときだけ使う。ユーザーとパスワードは秘密の側に置く", () => {
  const b = load(SMTP);
  assert.deepEqual(b.config.mail, {
    transport: "smtp",
    host: "sv1234.example-server.jp",
    port: 465,
    security: "tls",
    from: "no-reply@example.jp",
  });
  assert.deepEqual(b.secrets.smtp, { user: "no-reply@example.jp", password: "smtp-secret-value" });
  assert.ok(!JSON.stringify(b.config).includes("smtp-secret-value"), "パスワードは秘密の側にだけ置く");

  for (const key of ["MAIL_FROM", "SMTP_HOST", "SMTP_PORT", "SMTP_USER", "SMTP_PASSWORD"] as const) {
    assert.equal(load({ ...SMTP, [key]: "" }).config.mail.transport, "off", `${key} が空`);
  }
  for (const key of ["SMTP_USER", "SMTP_PASSWORD"] as const) {
    assert.equal(load({ ...SMTP, [key]: "" }).secrets.smtp, undefined, `${key} が空なら、秘密の側にも置かない`);
  }
});

test("SMTP は、465 番なら最初から TLS、587 番なら STARTTLS で送る。ほかのポートでは使わない（25 番は Cloudflare が止めている）", () => {
  const starttls = load({ ...SMTP, SMTP_PORT: "587" }).config.mail;
  assert.deepEqual(starttls, {
    transport: "smtp",
    host: "sv1234.example-server.jp",
    port: 587,
    security: "starttls",
    from: "no-reply@example.jp",
  });
  for (const SMTP_PORT of ["25", "2525", "1025", "0", "465x", "４６５", "abc", " 465"]) {
    assert.equal(load({ ...SMTP, SMTP_PORT }).config.mail.transport, "off", SMTP_PORT);
  }
});

test("SMTP は、送信元のアドレスとホスト名の形が正しいときだけ使う（形が違えば、使えるように見せて送るたびに失敗しないよう、止める）", () => {
  for (const MAIL_FROM of [
    "会員サービス <no-reply@example.jp>",
    "no-reply",
    "no reply@example.jp",
    "太郎@example.jp",
  ]) {
    assert.equal(load({ ...SMTP, MAIL_FROM }).config.mail.transport, "off", MAIL_FROM);
  }
  for (const SMTP_HOST of [
    "https://sv1234.example-server.jp",
    "sv1234.example-server.jp:465",
    "sv1234 .example-server.jp",
    "-sv1234.example-server.jp",
    "sv1234.example-server.jp.",
  ]) {
    assert.equal(load({ ...SMTP, SMTP_HOST }).config.mail.transport, "off", SMTP_HOST);
  }
  assert.equal(
    load({ ...SMTP, SMTP_HOST: "SV1234.Example-Server.JP" }).config.mail.transport,
    "smtp",
    "大文字は使える",
  );
});

test("SMTP を暗号化せずに送るのは、送り先がこの PC（localhost・127.0.0.1）のときだけ", () => {
  for (const SMTP_HOST of ["localhost", "127.0.0.1"]) {
    for (const SMTP_PORT of ["1025", "465", "587"]) {
      assert.deepEqual(
        load({ ...SMTP, SMTP_HOST, SMTP_PORT }).config.mail,
        { transport: "smtp", host: SMTP_HOST, port: Number(SMTP_PORT), security: "none", from: "no-reply@example.jp" },
        `${SMTP_HOST}:${SMTP_PORT}`,
      );
    }
    for (const SMTP_PORT of ["0", "65536", "abc"]) {
      assert.equal(load({ ...SMTP, SMTP_HOST, SMTP_PORT }).config.mail.transport, "off", `${SMTP_HOST}:${SMTP_PORT}`);
    }
  }
  for (const SMTP_HOST of ["localhost.example.jp", "127.0.0.1.example.jp", "192.168.1.10"]) {
    assert.equal(load({ ...SMTP, SMTP_HOST, SMTP_PORT: "1025" }).config.mail.transport, "off", SMTP_HOST);
  }
});

test("LINE・Google は、ID と秘密の値の両方がそろったときだけ使う", () => {
  const both = load({
    LINE_CHANNEL_ID: "line-id",
    LINE_CHANNEL_SECRET: "line-secret-value",
    GOOGLE_CLIENT_ID: "google-id",
    GOOGLE_CLIENT_SECRET: "google-secret-value",
  });
  assert.deepEqual(both.config.providers, { line: true, google: true });
  assert.deepEqual(both.secrets.line, { clientId: "line-id", clientSecret: "line-secret-value" });
  assert.deepEqual(both.secrets.google, { clientId: "google-id", clientSecret: "google-secret-value" });

  const half = load({ LINE_CHANNEL_ID: "line-id", GOOGLE_CLIENT_ID: "", GOOGLE_CLIENT_SECRET: "google-secret-value" });
  assert.deepEqual(half.config.providers, { line: false, google: false });
  assert.equal(half.secrets.line, undefined);
  assert.equal(half.secrets.google, undefined);
});

test("Turnstile は、サイトキーと秘密鍵の両方がそろったときだけ使う", () => {
  const both = load({ TURNSTILE_SITE_KEY: "site-key", TURNSTILE_SECRET_KEY: "turnstile-secret-value" });
  assert.equal(both.config.turnstileSiteKey, "site-key");
  assert.equal(both.secrets.turnstileSecretKey, "turnstile-secret-value");

  for (const env of [{ TURNSTILE_SITE_KEY: "site-key" }, { TURNSTILE_SECRET_KEY: "turnstile-secret-value" }]) {
    const b = load(env);
    assert.equal(b.config.turnstileSiteKey, undefined, Object.keys(env).join());
    assert.equal(b.secrets.turnstileSecretKey, undefined, Object.keys(env).join());
  }
});

test("利用規約・プライバシーポリシーの URL は http(s) のときだけ画面に出す", () => {
  const b = load({ TERMS_URL: "https://example.jp/terms", PRIVACY_URL: "javascript:alert(1)" });
  assert.equal(b.config.termsUrl, "https://example.jp/terms");
  assert.equal(b.config.privacyUrl, undefined);
});

test("お問い合わせ先（SUPPORT_URL）は https: か mailto: の形だけを使い、それ以外は設定なしとして扱う", () => {
  assert.equal(load({ SUPPORT_URL: "https://example.jp/support" }).config.supportUrl, "https://example.jp/support");
  assert.equal(load({ SUPPORT_URL: "mailto:support@example.jp" }).config.supportUrl, "mailto:support@example.jp");
  for (const value of [
    "",
    "javascript:alert(1)",
    "http://example.jp/support",
    "mailto:",
    "support@example.jp",
    "https://",
  ]) {
    assert.equal(load({ SUPPORT_URL: value }).config.supportUrl, undefined, value);
  }
});

test("必須の項目が無いか誤っているときは、項目名だけを知らせ、値は含めない", () => {
  const secrets = {
    LINE_CHANNEL_SECRET: "leak-line-secret",
    GOOGLE_CLIENT_SECRET: "leak-google-secret",
    SES_SECRET_ACCESS_KEY: "leak-ses-secret",
    SMTP_PASSWORD: "leak-smtp-secret",
    TURNSTILE_SECRET_KEY: "leak-turnstile-secret",
  };
  const cases: { env: Partial<Env>; keys: string[] }[] = [
    {
      env: { APP_NAME: "", BASE_URL: "", BETTER_AUTH_SECRET: "" },
      keys: ["APP_NAME", "BASE_URL", "BETTER_AUTH_SECRET"],
    },
    { env: { BASE_URL: "ftp://leak-base-url.example.jp", BETTER_AUTH_SECRET: "leak-auth-secret" }, keys: ["BASE_URL"] },
    { env: { BASE_URL: "leak base url", BETTER_AUTH_SECRET: "leak-auth-secret" }, keys: ["BASE_URL"] },
    { env: { APP_NAME: "", BETTER_AUTH_SECRET: "leak-auth-secret" }, keys: ["APP_NAME"] },
  ];
  for (const { env, keys } of cases) {
    const r = loadBindings(new Request(`${PROD}/`), { ...REQUIRED, ...secrets, ...env });
    assert.equal(r.ok, false);
    const error = r.ok ? "" : r.error;
    assert.equal(error, `環境変数の設定に誤りがあります: ${keys.join(", ")}`);
    assert.doesNotMatch(error, /leak|secret-value/);
  }
});

test("BASE_URL は Origin にそろえる（スキーム・ホストの大文字と末尾の / は直す）。Secure の判定も、そろえた値で行う", () => {
  for (const BASE_URL of [
    "HTTPS://Member.Example.JP",
    "https://member.example.jp/",
    "HTTPS://MEMBER.EXAMPLE.JP:443/",
  ]) {
    const { config } = load({ BASE_URL });
    assert.equal(config.baseUrl, PROD, BASE_URL);
    assert.equal(config.secure, true, BASE_URL);
  }
  const dev = load({ BASE_URL: "HTTP://LOCALHOST:8787/" });
  assert.equal(dev.config.baseUrl, "http://localhost:8787");
  assert.equal(dev.config.secure, false);
});

test("BASE_URL にパス・クエリ・ハッシュが付いていれば、設定の誤りにする", () => {
  for (const BASE_URL of [
    "https://member.example.jp/member",
    "https://member.example.jp/member/",
    "https://member.example.jp/?from=x",
    "https://member.example.jp/#top",
  ]) {
    const r = loadBindings(new Request(`${PROD}/`), { ...REQUIRED, BASE_URL });
    assert.equal(r.ok ? "" : r.error, "環境変数の設定に誤りがあります: BASE_URL", BASE_URL);
  }
});

test("Mailpit は、URL の末尾の / を除く。URL と送信元を省けば、ローカル開発の既定の値を使う", () => {
  assert.deepEqual(load({ MAIL_TRANSPORT: "mailpit" }).config.mail, {
    transport: "mailpit",
    url: "http://localhost:8025",
    from: "no-reply@localhost",
  });
  const env = { MAIL_TRANSPORT: "mailpit", MAILPIT_URL: "http://mailpit:1080/api//", MAIL_FROM: "a@example.jp" };
  assert.deepEqual(load(env).config.mail, {
    transport: "mailpit",
    url: "http://mailpit:1080/api",
    from: "a@example.jp",
  });
  // 空の値は、省いたときと同じ
  assert.deepEqual(load({ MAIL_TRANSPORT: "mailpit", MAILPIT_URL: "", MAIL_FROM: "" }).config.mail, {
    transport: "mailpit",
    url: "http://localhost:8025",
    from: "no-reply@localhost",
  });
});

test("任意の項目の値が文字列でなければ、設定なしとして扱う", () => {
  const broken: Env = { ...REQUIRED };
  Reflect.set(broken, "TERMS_URL", 1);
  Reflect.set(broken, "MAIL_TRANSPORT", 1);
  const r = loadBindings(new Request(`${PROD}/`), broken);
  assert.ok(r.ok);
  assert.deepEqual([r.bindings.config.termsUrl, r.bindings.config.mail], [undefined, { transport: "off" }]);
  const mailpit: Env = { ...REQUIRED, MAIL_TRANSPORT: "mailpit" };
  Reflect.set(mailpit, "MAIL_FROM", 1);
  const m = loadBindings(new Request(`${PROD}/`), mailpit);
  assert.ok(m.ok);
  assert.deepEqual(m.bindings.config.mail, {
    transport: "mailpit",
    url: "http://localhost:8025",
    from: "no-reply@localhost",
  });
});

test("URL の項目は、値の全体の形を見る", () => {
  for (const value of ["x http://example.jp", "xhttps://example.jp", "//example.jp"]) {
    assert.equal(load({ TERMS_URL: value }).config.termsUrl, undefined, value);
  }
  assert.equal(load({ TERMS_URL: "http://example.jp/terms" }).config.termsUrl, "http://example.jp/terms");
  for (const value of [
    "x https://example.jp",
    "https://example.jp/a b",
    "https:// example.jp",
    "https:///example.jp",
    "x mailto:a@example.jp",
    "mailto:a@example.jp x",
    "mailto:a b@example.jp",
    "mailto:a@b@example.jp",
    "mailto:@example.jp",
    "mailto:a@",
  ]) {
    assert.equal(load({ SUPPORT_URL: value }).config.supportUrl, undefined, value);
  }
  assert.equal(load({ SUPPORT_URL: "https://a" }).config.supportUrl, "https://a");
});

test("BASE_URL は http か https だけ。http の本番のアドレスなら Secure にしない", () => {
  // 末尾の / があっても（http・https でないスキームは、/ が無いとパスが空になる）
  for (const BASE_URL of ["httpss://example.jp", "xhttp://example.jp", "httpss://example.jp/", "xhttp://example.jp/"]) {
    const r = loadBindings(new Request(`${PROD}/`), { ...REQUIRED, BASE_URL });
    assert.equal(r.ok ? "" : r.error, "環境変数の設定に誤りがあります: BASE_URL", BASE_URL);
  }
  assert.equal(load({ BASE_URL: "http://member.example.jp" }).config.secure, false);
});

test("SMTP のホスト名とポートの形の境目", () => {
  const transport = (over: Partial<Env>) => load({ ...SMTP, ...over }).config.mail.transport;
  const label = "a".repeat(63);
  for (const SMTP_HOST of [label, `${label}.jp`, `a.${label}`, "a-b.c-d", "a"]) {
    assert.equal(transport({ SMTP_HOST }), "smtp", SMTP_HOST);
  }
  for (const SMTP_HOST of [`${label}a`, `a.${label}a`, "a-.jp", "a.-b", "a.b-", "a..b", "a_b", "a.b_c"]) {
    assert.equal(transport({ SMTP_HOST }), "off", SMTP_HOST);
  }
  const local = (SMTP_PORT: string) => transport({ SMTP_HOST: "localhost", SMTP_PORT });
  assert.deepEqual([local("1"), local("65535"), local("65536")], ["smtp", "smtp", "off"]);
  assert.deepEqual([local("000001"), local("x1"), local("1x")], ["off", "off", "off"]);
});

test("公開案内の3リンクは認証と別の HTTPS ホストを指す", () => {
  const { config } = load({
    TERMS_URL: "https://guide.example.jp/terms",
    PRIVACY_URL: "https://guide.example.jp/privacy",
    SUPPORT_URL: "https://guide.example.jp/support",
  });
  assert.equal(config.termsUrl, "https://guide.example.jp/terms");
  assert.equal(config.privacyUrl, "https://guide.example.jp/privacy");
  assert.equal(config.supportUrl, "https://guide.example.jp/support");
});

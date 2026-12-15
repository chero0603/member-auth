// npm run dev の起動時の案内（scripts/dev.mjs が src/dev-origin.ts の consoleTransportNotice で作る）
import assert from "node:assert/strict";
import { test } from "node:test";
import { baseUrlForRequest, consoleTransportNotice, isLocalBaseUrl } from "../src/dev-origin.ts";

const opts = { varsFile: ".dev.vars", port: 8787 };

test("BASE_URL が localhost でなければ、送信方法が off になり、その機能が出ないことと直し方を伝える", () => {
  // LAN のアドレス・*.local・トンネルの https（docs/setup.md「iPhone など、同じネットワークの端末から開く」）
  for (const baseUrl of ["http://192.168.1.10:8787", "http://my-mac.local:8787", "https://abc.trycloudflare.com"]) {
    assert.equal(
      consoleTransportNotice(baseUrl, { ...opts, noDocker: false }),
      `MAIL_TRANSPORT=console ですが、BASE_URL（${baseUrl}）が localhost ではないため、メールの送信方法は off になり、メールでのログインの機能は画面に出ません。BASE_URL を http://localhost:8787 にするか、.dev.vars を MAIL_TRANSPORT=mailpit にしてください。`,
    );
    // Docker を使わない起動は、送信方法を --var で console にし、Mailpit も起動しないので、Mailpit を使うには
    // Docker を使う npm run dev で起動すると伝える
    assert.equal(
      consoleTransportNotice(baseUrl, { ...opts, noDocker: true }),
      `MAIL_TRANSPORT=console ですが、BASE_URL（${baseUrl}）が localhost ではないため、メールの送信方法は off になり、メールでのログインの機能は画面に出ません。BASE_URL を http://localhost:8787 にするか、Docker を使う npm run dev で起動して .dev.vars を MAIL_TRANSPORT=mailpit にしてください。`,
    );
  }
  // BASE_URL を設定していない（wrangler.jsonc の値が使われる）
  assert.match(consoleTransportNotice("", { ...opts, noDocker: false }) ?? "", /BASE_URL（未設定）/);
});

test("BASE_URL が localhost なら、今までどおりターミナルに出ると伝える（Docker を使わない起動では、そのための設定なので伝えない）", () => {
  for (const baseUrl of ["http://localhost:8787", "http://127.0.0.1:8787"]) {
    assert.equal(
      consoleTransportNotice(baseUrl, { ...opts, noDocker: false }),
      "MAIL_TRANSPORT=console のため、メールは Mailpit に届かず、このターミナルに出ます。Mailpit で受け取るには .dev.vars を MAIL_TRANSPORT=mailpit にしてください。",
    );
    assert.equal(consoleTransportNotice(baseUrl, { ...opts, noDocker: true }), null);
  }
});

test("BASE_URL がローカル開発用か: http(s) の localhost か 127.x.x.x だけ。URL として読めなければ違う", () => {
  for (const url of ["http://localhost", "https://localhost:1", "http://127.0.0.1:8787", "http://127.255.10.123"]) {
    assert.equal(isLocalBaseUrl(url), true, url);
  }
  for (const url of [
    "",
    "localhost",
    "ftp://localhost",
    "xhttp://localhost",
    "http://x127.0.0.1",
    "http://127.0.0.1.example.jp",
  ]) {
    assert.equal(isLocalBaseUrl(url), false, url);
  }
});

test("ローカル開発中は、http の LAN のアドレス（プライベート IPv4 と *.local）で来た要求に、そのアドレスを使う", () => {
  const local = "http://localhost:8787";
  const used = (origin: string, base = local) => baseUrlForRequest(new Request(`${origin}/login?x=1`), base);
  for (const origin of [
    "http://10.0.0.5:8787",
    "http://10.255.100.200:8787",
    "http://172.16.0.1:8787",
    "http://172.31.0.1:8787",
    "http://192.168.1.10:8787",
    "http://mac.local:8787",
  ]) {
    assert.equal(used(origin), origin);
  }
  for (const origin of [
    "https://192.168.1.10",
    "http://localhost:9999",
    "http://11.0.0.5",
    "http://172.15.0.1",
    "http://172.32.0.1",
    "http://171.16.0.1",
    "http://192.169.1.10",
    "http://191.168.1.10",
    "http://110.0.0.5.example.jp",
    "http://10.0.0.5.example.jp",
    "http://mac.local.example.jp",
    "http://example.jp",
  ]) {
    assert.equal(used(origin), local, origin);
  }
  assert.equal(used("http://192.168.1.10:8787", "https://member.example.jp"), "https://member.example.jp");
});

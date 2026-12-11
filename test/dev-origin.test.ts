// npm run dev の起動時の案内（scripts/dev.mjs が src/dev-origin.ts の consoleTransportNotice で作る）
import assert from "node:assert/strict";
import { test } from "node:test";
import { consoleTransportNotice } from "../src/dev-origin.ts";

const opts = { varsFile: ".dev.vars", port: 8787 };

test("BASE_URL が localhost でなければ、送信方法が off になり、その機能が出ないことと直し方を伝える", () => {
  // LAN のアドレス・*.local・トンネルの https（README「スマホ実機で試す」）
  for (const baseUrl of ["http://192.168.1.10:8787", "http://my-mac.local:8787", "https://abc.trycloudflare.com"]) {
    assert.equal(
      consoleTransportNotice("MAIL_TRANSPORT", baseUrl, { ...opts, noDocker: false }),
      `MAIL_TRANSPORT=console ですが、BASE_URL（${baseUrl}）が localhost ではないため、メールの送信方法は off になり、メールでのログインの機能は画面に出ません。BASE_URL を http://localhost:8787 にするか、.dev.vars を MAIL_TRANSPORT=mailpit にしてください。`,
    );
    assert.equal(
      consoleTransportNotice("SMS_TRANSPORT", baseUrl, { ...opts, noDocker: false }),
      `SMS_TRANSPORT=console ですが、BASE_URL（${baseUrl}）が localhost ではないため、SMSの送信方法は off になり、SMSの機能は画面に出ません。BASE_URL を http://localhost:8787 にするか、.dev.vars を SMS_TRANSPORT=mailpit にしてください。`,
    );
    // Docker を使わない起動は、送信方法を --var で console にし、Mailpit も起動しないので、Mailpit を使うには
    // Docker を使う npm run dev で起動すると伝える
    assert.equal(
      consoleTransportNotice("SMS_TRANSPORT", baseUrl, { ...opts, noDocker: true }),
      `SMS_TRANSPORT=console ですが、BASE_URL（${baseUrl}）が localhost ではないため、SMSの送信方法は off になり、SMSの機能は画面に出ません。BASE_URL を http://localhost:8787 にするか、Docker を使う npm run dev で起動して .dev.vars を SMS_TRANSPORT=mailpit にしてください。`,
    );
  }
  // BASE_URL を設定していない（wrangler.jsonc の値が使われる）
  assert.match(consoleTransportNotice("MAIL_TRANSPORT", "", { ...opts, noDocker: false }) ?? "", /BASE_URL（未設定）/);
});

test("BASE_URL が localhost なら、今までどおりターミナルに出ると伝える（Docker を使わない起動では、そのための設定なので伝えない）", () => {
  for (const baseUrl of ["http://localhost:8787", "http://127.0.0.1:8787"]) {
    assert.equal(
      consoleTransportNotice("MAIL_TRANSPORT", baseUrl, { ...opts, noDocker: false }),
      "MAIL_TRANSPORT=console のため、メールは Mailpit に届かず、このターミナルに出ます。Mailpit で受け取るには .dev.vars を MAIL_TRANSPORT=mailpit にしてください。",
    );
    assert.equal(
      consoleTransportNotice("SMS_TRANSPORT", baseUrl, { ...opts, noDocker: false }),
      "SMS_TRANSPORT=console のため、SMSは Mailpit に届かず、このターミナルに出ます。Mailpit で受け取るには .dev.vars を SMS_TRANSPORT=mailpit にしてください。",
    );
    assert.equal(consoleTransportNotice("MAIL_TRANSPORT", baseUrl, { ...opts, noDocker: true }), null);
  }
});

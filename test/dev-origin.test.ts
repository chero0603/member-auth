// npm run dev の起動時の案内（scripts/dev.mjs が src/dev-origin.ts の consoleTransportNotice で作る）
import assert from "node:assert/strict";
import { test } from "node:test";
import { consoleTransportNotice } from "../src/dev-origin.ts";

const opts = { varsFile: ".dev.vars", port: 8787 };

test("BASE_URL が localhost でなければ、送信方法が off になり、その機能が出ないことと直し方を伝える", () => {
  // LAN のアドレス・*.local・トンネルの https（README「スマホ実機で試す」）
  for (const baseUrl of ["http://192.168.1.10:8787", "http://my-mac.local:8787", "https://abc.trycloudflare.com"]) {
    for (const noDocker of [false, true]) {
      const mail = consoleTransportNotice("MAIL_TRANSPORT", baseUrl, { ...opts, noDocker });
      assert.match(mail ?? "", /MAIL_TRANSPORT=console/, baseUrl);
      assert.match(mail ?? "", /off/, baseUrl);
      assert.match(mail ?? "", /メールでのログイン/, baseUrl);
      assert.match(mail ?? "", /BASE_URL を http:\/\/localhost:8787 に/, baseUrl);
      assert.match(mail ?? "", /MAIL_TRANSPORT=mailpit/, baseUrl);
      assert.doesNotMatch(mail ?? "", /このターミナルに出ます/, baseUrl);

      const sms = consoleTransportNotice("SMS_TRANSPORT", baseUrl, { ...opts, noDocker });
      assert.match(sms ?? "", /SMS_TRANSPORT=console/, baseUrl);
      assert.match(sms ?? "", /off/, baseUrl);
      assert.match(sms ?? "", /SMS/, baseUrl);
      assert.doesNotMatch(sms ?? "", /このターミナルに出ます/, baseUrl);
    }
  }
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

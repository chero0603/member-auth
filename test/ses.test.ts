import assert from "node:assert/strict";
import { afterEach, mock, test } from "node:test";
import type { Secrets } from "../src/config.ts";
import { sendMail } from "../src/infra/mail.ts";
import { appConfig, unusedConnect } from "./helpers.ts";

const config = appConfig();
const secrets: Secrets = {
  authSecret: "x".repeat(32),
  line: undefined,
  google: undefined,
  ses: { accessKeyId: "AKIDEXAMPLE", secretAccessKey: "secret" },
  smtp: undefined,
  turnstileSecretKey: undefined,
};
const mail = { to: "taro@example.jp", subject: "件名", text: "本文" };
// サンドボックスで未確認の宛先に送ったときの SES の文（https://docs.aws.amazon.com/ses/latest/dg/troubleshoot-error-messages.html）。
// 確かめられなかった identity として宛先が入りうる
const REJECTED_MESSAGE =
  "Email address is not verified. The following identities failed the check in region AP-NORTHEAST-1: taro@example.jp";

/** SES の応答を差し替え、sendMail が投げた誤りの文を返す */
async function failureOf(res: Response): Promise<string> {
  mock.method(globalThis, "fetch", async () => res);
  const e = await sendMail(config, secrets, mail, unusedConnect).then(
    () => assert.fail("送信の失敗を誤りにしていない"),
    (err: unknown) => err,
  );
  assert.ok(e instanceof Error);
  return e.message;
}

afterEach(() => mock.restoreAll());

test("SES の失敗: 誤りの文には状態コードとエラーの種類だけを入れ、応答の本文（宛先を含みうる）は入れない", async () => {
  const message = await failureOf(
    new Response(JSON.stringify({ message: REJECTED_MESSAGE }), {
      status: 400,
      headers: {
        "content-type": "application/json",
        "x-amzn-errortype": "MessageRejected:http://internal.amazon.com/coral/com.amazonaws.sesv2/",
      },
    }),
  );
  assert.doesNotMatch(message, /taro@example\.jp/);
  assert.doesNotMatch(message, /identities failed/);
  assert.match(message, /400/);
  assert.match(message, /MessageRejected/);
  assert.doesNotMatch(message, /coral/);
});

test("SES の失敗: エラーの種類がヘッダーに無ければ本文の __type から取る（名前空間は除く。code が文字列でなければ使わない）", async () => {
  const message = await failureOf(
    new Response(
      JSON.stringify({ code: 400, __type: "com.amazonaws.sesv2#BadRequestException", message: REJECTED_MESSAGE }),
      {
        status: 400,
        headers: { "content-type": "application/json" },
      },
    ),
  );
  assert.doesNotMatch(message, /taro@example\.jp/);
  assert.match(message, /400/);
  assert.match(message, /BadRequestException/);
  assert.doesNotMatch(message, /com\.amazonaws/);
});

test("SES の失敗: エラーの種類のヘッダーが複数あれば（カンマでつながる）、先頭を使う", async () => {
  const message = await failureOf(
    new Response("{}", { status: 400, headers: { "x-amzn-errortype": "MessageRejected, BadRequestException" } }),
  );
  assert.match(message, /（400 MessageRejected）/);
});

test("SES の失敗: エラーの種類のヘッダーが空なら、本文の code から取る", async () => {
  const message = await failureOf(
    new Response(JSON.stringify({ code: "MessageRejected", message: REJECTED_MESSAGE }), {
      status: 400,
      headers: { "x-amzn-errortype": "" },
    }),
  );
  assert.match(message, /（400 MessageRejected）/);
  assert.doesNotMatch(message, /taro@example\.jp/);
});

// 429 と 5xx は aws4fetch が待ちながら送り直すので、テストでは送り直さない 4xx で確かめる
test("SES の失敗: 本文が JSON でなくても、本文は誤りの文に入れない", async () => {
  const message = await failureOf(new Response(`<html>${REJECTED_MESSAGE}</html>`, { status: 403 }));
  assert.doesNotMatch(message, /taro@example\.jp/);
  assert.match(message, /403/);
});

test("SES の成功: 宛先・件名・本文を SES API v2 の形で送る", async () => {
  const sent = mock.method(globalThis, "fetch", async () => new Response("{}", { status: 200 }));
  await sendMail(config, secrets, mail, unusedConnect);
  const req = sent.mock.calls[0]?.arguments[0];
  assert.ok(req instanceof Request);
  assert.equal(req.url, "https://email.ap-northeast-1.amazonaws.com/v2/email/outbound-emails");
  assert.equal(req.method, "POST");
  assert.equal(req.headers.get("content-type"), "application/json");
  assert.match(
    req.headers.get("authorization") ?? "",
    /^AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE\/\d{8}\/ap-northeast-1\/ses\/aws4_request, /,
  );
  const body: unknown = await req.json();
  assert.deepEqual(body, {
    FromEmailAddress: "no-reply@example.jp",
    Destination: { ToAddresses: ["taro@example.jp"] },
    Content: {
      Simple: {
        Subject: { Data: "件名", Charset: "UTF-8" },
        Body: { Text: { Data: "本文", Charset: "UTF-8" } },
      },
    },
  });
});

test("SES の失敗: エラーの種類は、前後の空白を除く。英数字だけの形でなければ（宛先などが入りうる）、種類は不明とする", async () => {
  for (const [type, shown] of [
    ["MessageRejected , BadRequestException", "MessageRejected"],
    ["Message Rejected", "種類は不明"],
    ["MessageRejected!", "種類は不明"],
    ["<taro@example.jp", "種類は不明"],
  ] as const) {
    const message = await failureOf(new Response("{}", { status: 400, headers: { "x-amzn-errortype": type } }));
    assert.equal(message, `SES の送信に失敗しました（400 ${shown}）`);
  }
  assert.equal(await failureOf(new Response("{}", { status: 400 })), "SES の送信に失敗しました（400 種類は不明）");
});

test("メールを送れない設定（送信方法が off、SMTP のユーザーとパスワードが無い）なら、送らずに失敗にする", async () => {
  const log = mock.method(console, "log", () => {});
  const smtp = { transport: "smtp", host: "h", port: 465, security: "tls", from: "a@example.jp" } as const;
  for (const settings of [{ transport: "off" } as const, smtp]) {
    await assert.rejects(sendMail(appConfig({ mail: settings }), secrets, mail, unusedConnect), {
      message: "メール送信が設定されていません",
    });
  }
  assert.equal(log.mock.callCount(), 0);
});

test("Mailpit（ローカル開発）: 差出人・宛先・件名・本文を送信 API に渡し、失敗なら応答を誤りの文に入れる", async () => {
  const mailpit = appConfig({ mail: { transport: "mailpit", url: "http://localhost:8025", from: "a@example.jp" } });
  const sent = mock.method(globalThis, "fetch", async () => new Response("{}"));
  await sendMail(mailpit, secrets, mail, unusedConnect);
  const [url, init] = sent.mock.calls[0]?.arguments ?? [];
  assert.equal(url, "http://localhost:8025/api/v1/send");
  assert.deepEqual([init?.method, init?.headers], ["POST", { "content-type": "application/json" }]);
  assert.ok(typeof init?.body === "string");
  assert.deepEqual(JSON.parse(init.body), {
    From: { Name: "テスト会員", Email: "a@example.jp" },
    To: [{ Email: "taro@example.jp" }],
    Subject: "件名",
    Text: "本文",
  });
  mock.method(globalThis, "fetch", async () => new Response("理由", { status: 400 }));
  await assert.rejects(sendMail(mailpit, secrets, mail, unusedConnect), {
    message: "Mailpit への送信に失敗しました（400）: 理由",
  });
});

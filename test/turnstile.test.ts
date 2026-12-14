// Cloudflare Turnstile（ボット対策）の確認（src/infra/turnstile.ts）。siteverify の応答を差し替える
import assert from "node:assert/strict";
import { afterEach, mock, test } from "node:test";
import { verifyTurnstile } from "../src/infra/turnstile.ts";

afterEach(() => mock.restoreAll());

const answer = (body: string) => mock.method(globalThis, "fetch", async () => new Response(body));

test("秘密鍵が無ければ常に通し、あってトークンが無ければ通さない。どちらも問い合わせない", async () => {
  const sent = answer('{"success":true}');
  assert.equal(await verifyTurnstile(undefined, "", "192.0.2.1"), true);
  assert.equal(await verifyTurnstile("secret", "", "192.0.2.1"), false);
  assert.equal(sent.mock.callCount(), 0);
});

test("秘密鍵・トークン・IP アドレスを Cloudflare に送る。IP アドレスが分からなければ送らない", async () => {
  for (const [ip, fields] of [
    [
      "192.0.2.1",
      [
        ["secret", "secret"],
        ["response", "token"],
        ["remoteip", "192.0.2.1"],
      ],
    ],
    [
      undefined,
      [
        ["secret", "secret"],
        ["response", "token"],
      ],
    ],
  ] as const) {
    const sent = answer('{"success":true}');
    assert.equal(await verifyTurnstile("secret", "token", ip), true);
    const [url, init] = sent.mock.calls[0]?.arguments ?? [];
    assert.equal(url, "https://challenges.cloudflare.com/turnstile/v0/siteverify");
    assert.equal(init?.method, "POST");
    assert.ok(init.body instanceof FormData);
    assert.deepEqual([...init.body], fields);
    mock.restoreAll();
  }
});

test("成功と答えたときだけ通す（失敗・形の違う応答・JSON でない応答は通さない）", async () => {
  for (const body of ['{"success":false}', '{"success":"true"}', "{}", "<html>"]) {
    answer(body);
    assert.equal(await verifyTurnstile("secret", "token", undefined), false, body);
  }
});

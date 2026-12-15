// メールの送信の時間の上限（docs/production.md「運用メモ」）。送り先（fetch）と時刻（AbortSignal.timeout）を差し替える
import assert from "node:assert/strict";
import { afterEach, mock, test } from "node:test";
import type { Secrets } from "../src/config.ts";
import { sendCodeMail, sendMail } from "../src/infra/mail.ts";
import { appConfig, unusedConnect } from "./helpers.ts";

/** 送信にかける時間の上限（docs/production.md「運用メモ」の 5 秒） */
const LIMIT_MS = 5000;

const secrets: Secrets = {
  authSecret: "x".repeat(32),
  line: undefined,
  google: undefined,
  ses: { accessKeyId: "AKIDEXAMPLE", secretAccessKey: "secret" },
  smtp: undefined,
  turnstileSecretKey: undefined,
};
const mail = { to: "taro@example.jp", subject: "件名", text: "本文" };
const mailpit = appConfig({ mail: { transport: "mailpit", url: "http://localhost:8025", from: "no-reply@localhost" } });

afterEach(() => mock.restoreAll());

for (const status of [429, 503]) {
  test(`SES が ${status} を返し続けても、送り直しは 2 回までにして、時間の上限より前に、送れなかったことにする`, async () => {
    let calls = 0;
    mock.method(globalThis, "fetch", async () => {
      // 3 回より多く送ったら、送り直しの待ち（本物の時間）を重ねる前に失敗にする
      if (++calls > 3) throw new Error(`送り直しが 2 回を超えた（${calls} 回目）`);
      return new Response("{}", { status });
    });
    const start = performance.now();
    await assert.rejects(
      sendCodeMail(appConfig(), secrets, mail, unusedConnect),
      new RegExp(`SES の送信に失敗しました（${status} `),
    );
    const elapsed = performance.now() - start;
    assert.ok(elapsed < LIMIT_MS, `${Math.round(elapsed)} ミリ秒かかった`);
    assert.equal(calls, 3);
  });
}

test("通知メールは画面が待たないので、上限をかけず、SES の 429 が 3 回続いても送り直して届ける", async () => {
  const requested = shortenTimeouts();
  let calls = 0;
  mock.method(globalThis, "fetch", async () => new Response("{}", { status: ++calls <= 3 ? 429 : 200 }));
  await sendMail(appConfig(), secrets, mail, unusedConnect);
  assert.equal(calls, 4);
  assert.deepEqual(requested, []);
});

/** 接続を受けたまま応答しない送り先。fetch に渡した signal が止まったときだけ、fetch と同じく止まった理由で失敗する */
function hangingFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const signal = input instanceof Request ? input.signal : init?.signal;
  if (signal?.aborted) return Promise.reject(signal.reason);
  return new Promise((_, reject) => signal?.addEventListener("abort", () => reject(signal.reason), { once: true }));
}

/** 時間の上限（AbortSignal.timeout）が切れるのを待たないよう、10 ミリ秒で切れるようにする。求められた時間を控える */
function shortenTimeouts(): number[] {
  const requested: number[] = [];
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  mock.method(AbortSignal, "timeout", (ms: number) => {
    requested.push(ms);
    return timeout(10);
  });
  return requested;
}

const sends: [string, () => Promise<void>][] = [
  ["SES", () => sendCodeMail(appConfig(), secrets, mail, unusedConnect)],
  ["Mailpit へのメール", () => sendCodeMail(mailpit, secrets, mail, unusedConnect)],
];

for (const [name, send] of sends) {
  test(`${name}: 送り先が応答しなければ、時間の上限で打ち切って、送れなかったことにする`, {
    timeout: 2000,
  }, async () => {
    const requested = shortenTimeouts();
    mock.method(globalThis, "fetch", hangingFetch);
    await assert.rejects(send(), { name: "TimeoutError" });
    assert.deepEqual(requested, [LIMIT_MS]);
  });
}

// npm test（e2e）と npm run dev:isolated が使う、ダミーの設定ファイルと空いているポートの押さえ方（scripts/isolated-env.mjs）
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { reservePort, writeIsolatedEnv } from "../scripts/isolated-env.mjs";

/** 127.0.0.1 の空いているポートを 1 つふさぎ、その番号と、ふさぐのをやめる関数を返す */
async function occupy(): Promise<{ port: number; close: () => Promise<void> }> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  return { port: address.port, close: () => new Promise((resolve) => server.close(() => resolve())) };
}

test("望んだポートが空いていれば、そのポートを押さえ、放すとまた使える", async () => {
  const { port, close } = await occupy();
  await close();
  const reserved = await reservePort(port);
  assert.equal(reserved.port, port);
  await reserved.release();
  const again = await reservePort(port);
  assert.equal(again.port, port, "放したあとは、また望んだポートを使える");
  await again.release();
});

test("望んだポートがふさがっていれば、ほかの空いているポートを押さえる", async () => {
  const { port, close } = await occupy();
  try {
    const reserved = await reservePort(port);
    assert.notEqual(reserved.port, port);
    await reserved.release();
  } finally {
    await close();
  }
});

test("同時に始めた 2 つ目は、1 つ目が押さえているあいだ、同じポートを選ばない（2 つの作業ツリーで同時に動かせるように）", async () => {
  const { port, close } = await occupy();
  await close();
  const [first, second] = await Promise.all([reservePort(port), reservePort(port)]);
  assert.notEqual(first.port, second.port);
  assert.ok([first.port, second.port].includes(port), "どちらか 1 つは望んだポート");
  await Promise.all([first.release(), second.release()]);
});

test("設定ファイルを使い回すときも、BASE_URL は今のポートに合わせ、秘密の値は変えない（ログインが切れないように）", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "isolated-env-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = writeIsolatedEnv(dir, "http://localhost:8790", { keep: true });
  const secret = (text: string) => text.match(/^BETTER_AUTH_SECRET=.*$/m)?.[0];
  const first = readFileSync(file, "utf8");
  writeIsolatedEnv(dir, "http://localhost:40123", { keep: true });
  const second = readFileSync(file, "utf8");
  assert.match(second, /^BASE_URL=http:\/\/localhost:40123$/m);
  assert.doesNotMatch(second, /8790/);
  assert.equal(secret(second), secret(first));
});

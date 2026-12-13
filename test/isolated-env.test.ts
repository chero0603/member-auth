// npm test（e2e）と npm run dev:isolated が使う、ダミーの設定ファイルと空いているポートの選び方（scripts/isolated-env.mjs）
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { freePort, writeIsolatedEnv } from "../scripts/isolated-env.mjs";

test("OS が選ぶ空いているポートを返し、そのポートは待ち受けに使える", async () => {
  const port = await freePort();
  assert.ok(port > 0);
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));
  await new Promise<void>((resolve) => server.close(() => resolve()));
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

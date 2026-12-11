// 実際の秘密の値（.dev.vars）を使わずに wrangler dev を動かすための、ダミー値の env ファイルを作る。
// wrangler は --env-file を渡すと .dev.vars を読まない。npm test（scripts/e2e.mjs）と npm run dev:isolated が使う。
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { join } from "node:path";

/**
 * dir に isolated.env を作り、そのパスを返す。
 * keep が true で、すでにあれば作り直さない（起動のたびにログインが切れないようにする）
 */
export function writeIsolatedEnv(dir, baseUrl, { keep = false } = {}) {
  mkdirSync(dir, { recursive: true });
  const file = join(dir, "isolated.env");
  if (keep && existsSync(file)) return file;
  writeFileSync(
    file,
    [
      `BASE_URL=${baseUrl}`,
      `BETTER_AUTH_SECRET=${randomBytes(32).toString("base64")}`,
      // メール・SMS は送らず、ターミナルに出す
      "MAIL_TRANSPORT=console",
      "SMS_TRANSPORT=console",
      "MAIL_FROM=no-reply@example.jp",
      // 転送先URLの確認だけに使うダミー値
      "LINE_CHANNEL_ID=1234567890",
      "LINE_CHANNEL_SECRET=isolated-dummy",
      "GOOGLE_CLIENT_ID=isolated-dummy.apps.googleusercontent.com",
      "GOOGLE_CLIENT_SECRET=isolated-dummy",
      "TURNSTILE_SITE_KEY=",
      "TURNSTILE_SECRET_KEY=",
    ].join("\n") + "\n",
  );
  return file;
}

/**
 * dir を保存先にして wrangler を動かすための環境変数。ログとローカルの登録情報（dev registry）も dir の下に置き、
 * ユーザー全体の ~/.config/.wrangler（npm run dev と共有）に書かない
 */
export const isolatedWranglerEnv = (dir) => ({
  ...process.env,
  WRANGLER_SEND_METRICS: "false",
  WRANGLER_LOG_PATH: join(dir, "logs"),
  WRANGLER_REGISTRY_PATH: join(dir, "registry"),
});

// 実際の秘密の値（~/.config/member-auth/dev.vars）を使わずに wrangler dev を動かすための、ダミー値の env ファイルを作る。
// wrangler は --env-file を渡すと .dev.vars を読まない。npm test（scripts/e2e.mjs）と npm run dev:isolated が使う。
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { createServer } from "node:net";
import { join } from "node:path";

/**
 * preferred（127.0.0.1）が空いていれば preferred を、ふさがっていれば OS が選んだ空いているポートを、release を呼ぶまで
 * 押さえておく。準備のあいだ押さえ、wrangler dev を起動する直前に放す。同時に始めたほかの npm test や
 * npm run dev:isolated（ほかの作業ツリー）は、押さえているポートを選ばない（空いているかを確かめるだけでは、
 * 確かめてから使うまでのあいだに同じポートを選び合う）
 */
export async function reservePort(preferred) {
  const listen = (port) =>
    new Promise((resolve) => {
      const server = createServer();
      server.once("error", () => resolve(null));
      server.listen(port, "127.0.0.1", () => resolve(server));
    });
  const server = (await listen(preferred)) ?? (await listen(0));
  // 放し忘れて終わるときに、押さえたままプロセスが残らないように
  server.unref();
  let released;
  return {
    port: server.address().port,
    release: () => (released ??= new Promise((resolve) => server.close(() => resolve()))),
  };
}

/**
 * dir に isolated.env を作り、そのパスを返す。
 * keep が true で、すでにあれば作り直さない（起動のたびにログインが切れないようにする）。ポートが変わることがあるので、
 * BASE_URL だけは今の値にする
 */
export function writeIsolatedEnv(dir, baseUrl, { keep = false } = {}) {
  mkdirSync(dir, { recursive: true });
  const file = join(dir, "isolated.env");
  if (keep && existsSync(file)) {
    const text = readFileSync(file, "utf8");
    const next = text.replace(/^BASE_URL=.*$/m, `BASE_URL=${baseUrl}`);
    if (next !== text) writeFileSync(file, next);
    return file;
  }
  writeFileSync(
    file,
    [
      `BASE_URL=${baseUrl}`,
      `BETTER_AUTH_SECRET=${randomBytes(32).toString("base64")}`,
      // メールは送らず、ターミナルに出す
      "MAIL_TRANSPORT=console",
      "MAIL_FROM=no-reply@example.jp",
      // 転送先URLの確認だけに使うダミー値
      "LINE_CHANNEL_ID=1234567890",
      "LINE_CHANNEL_SECRET=isolated-dummy",
      "GOOGLE_CLIENT_ID=isolated-dummy.apps.googleusercontent.com",
      "GOOGLE_CLIENT_SECRET=isolated-dummy",
      "TURNSTILE_SITE_KEY=",
      "TURNSTILE_SECRET_KEY=",
      // お問い合わせ先の案内を出すためのダミー値（送られない）
      "SUPPORT_URL=mailto:support@example.jp",
    ].join("\n") + "\n",
  );
  return file;
}

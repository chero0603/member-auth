// e2e の準備と起動（保存先と設定、マイグレーション、Chromium、wrangler dev の起動と止め方、ローカル D1 の読み書き）。読み込むと準備をして wrangler dev を起動する
import { spawn, spawnSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { readdirSync, rmSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { reservePort, writeIsolatedEnv } from "../scripts/isolated-env.mjs";

// E2E_PORT が無ければ、8788 が空いていれば 8788、ふさがっていれば空いているポートを、wrangler dev を起動する直前まで
// 押さえておく（2 つの作業ツリーで同時に動かせる）
const reserved = process.env.E2E_PORT ? null : await reservePort(8788);
const PORT = reserved ? reserved.port : Number(process.env.E2E_PORT);
export const B = `http://localhost:${PORT}`;
export const PERSIST = ".wrangler/e2e";
const isWin = process.platform === "win32";
const wranglerEnv = { ...process.env, WRANGLER_SEND_METRICS: "false", CI: "1" };

// ---------- 準備 ----------

rmSync(PERSIST, { recursive: true, force: true });
// 実際の秘密の値（~/.config/member-auth/dev.vars）は使わない。ダミー値の env ファイルを --env-file で渡す
export const ENV_FILE = writeIsolatedEnv(PERSIST, B);

const migrate = spawnSync("npx", ["wrangler", "d1", "migrations", "apply", "DB", "--local", "--persist-to", PERSIST], {
  env: wranglerEnv,
  encoding: "utf8",
  shell: isWin,
});
if (migrate.status !== 0) {
  console.error(migrate.stdout, migrate.stderr);
  process.exit(1);
}

// パスキーの確認に使う Chromium。ダウンロード済みなら何もしない（Playwright を更新したときは新しい版を入れる）
const browserInstall = spawnSync("npx", ["playwright", "install", "--only-shell", "chromium"], {
  stdio: "inherit",
  shell: isWin,
});
if (browserInstall.status !== 0) {
  console.error(
    "Chromium のダウンロードに失敗しました。ネットワークを確かめて、もう一度 npm test を実行してください。",
  );
  process.exit(1);
}

// E2E_PORT で決めたポートだけ確かめる（押さえたポートには応答しないので確かめない）
if (!reserved) {
  try {
    await fetch(`${B}/`);
    console.error(
      `ポート ${PORT} がすでに使われています。E2E_PORT=8790 npm test のように別のポートを指定してください。`,
    );
    process.exit(1);
  } catch {}
}

export let log = "";
let dev;
/** envFile の設定で wrangler dev を起動する（出力は log に足す） */
function launchDev(envFile) {
  dev = spawn(
    "npx",
    [
      "wrangler",
      "dev",
      "--port",
      String(PORT),
      "--ip",
      "127.0.0.1",
      "--persist-to",
      PERSIST,
      "--env-file",
      envFile,
      "--show-interactive-dev-session=false",
    ],
    // 子プロセス（wrangler・workerd）ごと止められるよう、別のプロセスグループで起動する
    { env: wranglerEnv, shell: isWin, detached: !isWin },
  );
  dev.stdout.on("data", (d) => {
    log += d;
    if (process.env.E2E_VERBOSE) process.stdout.write(d);
  });
  dev.stderr.on("data", (d) => {
    log += d;
    if (process.env.E2E_VERBOSE) process.stderr.write(d);
  });
}

/** 起動した wrangler dev が応答するまで待つ。応答したら "ready"、ポートの取り合いで落ちたら "address-in-use"、ほかは "failed" */
async function waitReady(since) {
  for (let i = 0; i <= 90; i++) {
    try {
      if ((await fetch(`${B}/assets/app.css`)).ok) return "ready";
    } catch {}
    if (log.slice(since).includes("Address already in use")) return "address-in-use";
    if (dev.exitCode !== null) return "failed";
    await sleep(1000);
  }
  return "failed";
}

// wrangler は中の接続口に空いているポートを選んで使うので、ほかの作業ツリーの wrangler dev とほぼ同時に起動すると、
// 同じポートを選び合って落ちることがある（Address already in use）。そのときだけ、間をおいて起動し直す
const LAUNCH_TRIES = 3;

/** envFile の設定で wrangler dev を起動し、応答するまで待つ */
async function startDev(envFile) {
  await reserved?.release();
  for (let attempt = 1; ; attempt++) {
    const since = log.length;
    launchDev(envFile);
    const result = await waitReady(since);
    if (result === "ready") return;
    stopDev();
    if (result === "address-in-use" && attempt < LAUNCH_TRIES) {
      await sleep(1000 + Math.random() * 2000);
      continue;
    }
    console.error(`wrangler dev が起動しませんでした\n${log.slice(since)}`);
    process.exit(1);
  }
}
export const stopDev = () => {
  if (dev.exitCode !== null) return;
  try {
    if (isWin) spawnSync("taskkill", ["/pid", String(dev.pid), "/T", "/F"]);
    else process.kill(-dev.pid, "SIGTERM");
  } catch {}
};
/**
 * 止めてから envFile の設定で起動し直す（保存先とポートは同じ）。前のプロセスが終わり、ポートが接続を断るように
 * なるまで待ってから起動する（応答が遅いだけのときは、まだ止まっていないとみなす）
 */
export async function restartDev(envFile) {
  const exited = dev.exitCode === null ? new Promise((resolve) => dev.once("exit", resolve)) : Promise.resolve();
  stopDev();
  await Promise.race([exited, sleep(10_000)]);
  for (let i = 0; ; i++) {
    try {
      await fetch(`${B}/assets/app.css`, { signal: AbortSignal.timeout(1000) });
    } catch (e) {
      if (e?.cause?.code === "ECONNREFUSED") break;
    }
    if (i > 50) throw new Error("wrangler dev が止まりませんでした");
    await sleep(200);
  }
  await startDev(envFile);
}
process.on("exit", stopDev);
process.on("SIGINT", () => process.exit(130));

await startDev(ENV_FILE);

const dbFile = (() => {
  const dir = join(PERSIST, "v3", "d1", "miniflare-D1DatabaseObject");
  const name = readdirSync(dir).find((f) => f.endsWith(".sqlite") && f !== "metadata.sqlite");
  return join(dir, name);
})();
export const db = new DatabaseSync(dbFile);
export const q = (sql, ...args) => db.prepare(sql).all(...args);
export const one = (sql, ...args) => db.prepare(sql).get(...args);
export const userId = (email) => one('SELECT "id" FROM "user" WHERE "email" = ?', email)?.id;
/** セッションを「ログインから1時間たった」状態にする */
export const ageSessions = (uid) =>
  db
    .prepare('UPDATE "session" SET "createdAt" = ? WHERE "userId" = ?')
    .run(new Date(Date.now() - 3600_000).toISOString(), uid);
/** コード送信の回数制限（再送の間隔・回数の上限）をテストのために消す */
export const resetThrottle = () => db.exec('DELETE FROM "throttle"');
/** 送り先の回数制限の記録を、sec 秒前に送ったことにする（待ち時間を早送りする） */
export const throttleKey = (prefix, value) => `${prefix}${createHash("sha256").update(value).digest("hex")}`;
export const rewindThrottle = (key, sec) =>
  db.prepare('UPDATE "throttle" SET "lastAt" = "lastAt" - ? WHERE "key" = ?').run(sec * 1000, key);
export const waitOf = (html) => Number(html.match(/data-wait="(\d+)"/)?.[1] ?? 0);

// 実際の秘密の値を使わない開発サーバー。使い方: npm run dev:isolated（止める: npm run dev:isolated -- --stop）
//
// npm run dev との違い:
// - .dev.vars を読まない（ダミー値の env ファイルを --env-file で渡す。scripts/isolated-env.mjs）
// - 別ポート（8790）・別の保存先（.wrangler/isolated）を使うので、npm run dev のデータに触れない
// - メール・SMS は送らず、確認コードはこのターミナルに出る
// - このマシンからだけ開ける（127.0.0.1）
// LINE・Google はダミー値なので、ボタンは出るがログインはできない。
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { writeIsolatedEnv } from "./isolated-env.mjs";

const PORT = Number(process.env.PORT ?? 8790);
const PERSIST = ".wrangler/isolated";
const PID_FILE = join(PERSIST, "dev.pid");
const isWin = process.platform === "win32";
const env = { ...process.env, WRANGLER_SEND_METRICS: "false" };

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

// ---------- 止める ----------

if (process.argv.includes("--stop")) {
  const pid = existsSync(PID_FILE) ? Number(readFileSync(PID_FILE, "utf8")) : 0;
  if (!pid || !alive(pid)) {
    console.log("起動していません。");
    process.exit(0);
  }
  process.kill(pid, "SIGTERM");
  for (let i = 0; i < 50 && alive(pid); i++) await sleep(100);
  console.log(alive(pid) ? `止まりませんでした（PID ${pid}）。` : "止めました。");
  process.exit(alive(pid) ? 1 : 0);
}

// ---------- 起動する ----------

const envFile = writeIsolatedEnv(PERSIST, `http://localhost:${PORT}`, { keep: true });

const migrate = spawnSync("npx", ["wrangler", "d1", "migrations", "apply", "DB", "--local", "--persist-to", PERSIST], {
  env: { ...env, CI: "1" },
  stdio: "inherit",
  shell: isWin,
});
if (migrate.status !== 0) {
  console.error("\nローカル D1 のマイグレーションに失敗しました。");
  process.exit(migrate.status ?? 1);
}

console.log(`\n  http://localhost:${PORT}（ダミーの設定。確認コードはこのターミナルに出ます）\n`);

const dev = spawn(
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
  // 子プロセス（wrangler・workerd）ごと止められるよう、別のプロセスグループで起動する（scripts/e2e.mjs と同じ）
  { env, stdio: ["ignore", "inherit", "inherit"], shell: isWin, detached: !isWin },
);
writeFileSync(PID_FILE, String(process.pid));

const stopDev = () => {
  rmSync(PID_FILE, { force: true });
  if (dev.exitCode !== null) return;
  try {
    if (isWin) spawnSync("taskkill", ["/pid", String(dev.pid), "/T", "/F"]);
    else process.kill(-dev.pid, "SIGTERM");
  } catch {}
};
process.on("exit", stopDev);
process.on("SIGINT", () => process.exit(130));
process.on("SIGTERM", () => process.exit(143));
dev.on("exit", (code, signal) => process.exit(code ?? (signal ? 0 : 1)));

// 実際の秘密の値を使わない開発サーバー。使い方: npm run dev:isolated（止める: npm run dev:isolated -- --stop）
//
// npm run dev との違い:
// - 実際の秘密の値（~/.config/member-auth/dev.vars）も、直下の .dev.vars も読まない（ダミー値の env ファイルを
//   --env-file で渡す。scripts/isolated-env.mjs）
// - 別ポート（8790。ふさがっていれば空いているポート）・別の保存先（.wrangler/isolated）を使うので、npm run dev の
//   データに触れない
// - メールは送らず、確認コードはこのターミナルに出る
// - このマシンからだけ開ける（127.0.0.1）
// LINE・Google はダミー値なので、ボタンは出るがログインはできない。
import { spawn, spawnSync } from "node:child_process";
import { linkSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { reservePort, writeIsolatedEnv } from "./isolated-env.mjs";

// PORT が無ければ、8790 が空いていれば 8790、ふさがっていれば空いているポートを、wrangler dev を起動する直前まで
// 押さえておく（2 つの作業ツリーで同時に動かせる）
const reserved = process.env.PORT ? null : await reservePort(8790);
const PORT = reserved ? reserved.port : Number(process.env.PORT);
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
/** PID ファイルが指すプロセス。ファイルが無いか読めなければ 0 */
const readPid = (file = PID_FILE) => {
  try {
    return Number(readFileSync(file, "utf8")) || 0;
  } catch {
    return 0;
  }
};
/**
 * pid が動いている dev:isolated か。前の残りの PID ファイルの PID が、ほかのプロセスに使い回されていることがあるので、
 * 動いているかに加えてコマンドラインも確かめる（Windows では手軽に読めないので、動いているかだけで判断する）
 */
const isDevIsolated = (pid) => {
  if (!pid || pid === process.pid || !alive(pid)) return false;
  if (isWin) return true;
  const ps = spawnSync("ps", ["-o", "command=", "-p", String(pid)], { encoding: "utf8" });
  // ps が無い・この使い方を受け付けない環境では確かめられないので、動いているかだけで判断する
  if (ps.status !== 0) return true;
  return ps.stdout.includes("dev-isolated.mjs");
};

// ---------- 止める ----------

if (process.argv.includes("--stop")) {
  const pid = readPid();
  if (!isDevIsolated(pid)) {
    console.log("起動していません。");
    process.exit(0);
  }
  process.kill(pid, "SIGTERM");
  for (let i = 0; i < 50 && alive(pid); i++) await sleep(100);
  console.log(alive(pid) ? `止まりませんでした（PID ${pid}）。` : "止めました。");
  process.exit(alive(pid) ? 1 : 0);
}

// ---------- 起動する ----------

// すでに動いているものがあれば、2 つ目は起動しない。2 つ目はポートと .wrangler/isolated の D1 を取り合い、
// PID ファイルを上書きしたり消したりして、1 つ目を --stop で止められなくするため。
// PID ファイルは、無いときだけ置く。中身を書いた自分用のファイルを link で置くので（置き先があれば失敗する）、
// 書きかけの空のファイルをほかの起動に見せない。残っていても、指すプロセスが dev:isolated でなければ前の残りとして
// 片付ける。片付けは別の名前に移してから行い（rename は 1 つの起動しか成功しない）、移したものが見たものと違えば
// （その間にほかの起動が置いたもの）元に戻す。同時に起動したほかの起動の PID ファイルを消さないため
function claimPidFile() {
  mkdirSync(PERSIST, { recursive: true });
  const mine = `${PID_FILE}.${process.pid}`;
  writeFileSync(mine, String(process.pid));
  // PID ファイルを置く。置き先があれば false。ハードリンクを作れない場所（一部のネットワークドライブなど）では、
  // 無いときだけ作る（wx）で置く
  const place = () => {
    try {
      linkSync(mine, PID_FILE);
      return true;
    } catch (e) {
      if (e?.code === "EEXIST") return false;
    }
    try {
      writeFileSync(PID_FILE, String(process.pid), { flag: "wx" });
      return true;
    } catch (e) {
      if (e?.code === "EEXIST") return false;
      throw e;
    }
  };
  try {
    for (;;) {
      if (place()) return 0;
      const running = readPid();
      if (isDevIsolated(running)) return running;
      const aside = `${PID_FILE}.stale.${process.pid}`;
      try {
        renameSync(PID_FILE, aside);
      } catch (e) {
        if (e?.code !== "ENOENT") throw e;
        continue; // ほかの起動が先に片付けた
      }
      if (readPid(aside) !== running) {
        try {
          linkSync(aside, PID_FILE);
        } catch {}
      }
      rmSync(aside, { force: true });
    }
  } finally {
    rmSync(mine, { force: true });
  }
}
const running = claimPidFile();
if (running) {
  console.error(
    `dev:isolated はすでに動いています（PID ${running}）。止めるときは npm run dev:isolated -- --stop を実行してください。`,
  );
  process.exit(1);
}
// 終わるときは、PID ファイルが自分を指しているときだけ消す。マイグレーション中に止められても消すよう、ここで受け取る
process.on("exit", () => {
  if (readPid() === process.pid) rmSync(PID_FILE, { force: true });
});
process.on("SIGINT", () => process.exit(130));
process.on("SIGTERM", () => process.exit(143));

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

await reserved?.release();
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
const stopDev = () => {
  if (dev.exitCode !== null) return;
  try {
    if (isWin) spawnSync("taskkill", ["/pid", String(dev.pid), "/T", "/F"]);
    else process.kill(-dev.pid, "SIGTERM");
  } catch {}
};
process.on("exit", stopDev);
dev.on("exit", (code, signal) => process.exit(code ?? (signal ? 0 : 1)));

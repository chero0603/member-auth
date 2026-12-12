// ローカル開発サーバーの起動。使い方: npm run dev（Docker なし: npm run dev:nodocker）
//
// 1. 実際の秘密の値（リポジトリの外の ~/.config/member-auth/dev.vars）がなければ .dev.vars.example から作る
//    （BETTER_AUTH_SECRET は自動で生成）。古ければ知らせる。リポジトリの直下に以前の .dev.vars が残っていれば、
//    移し方を知らせて起動しない
// 2. MAIL_TRANSPORT か SMS_TRANSPORT が mailpit なら Mailpit（compose.yaml）を起動する
// 3. ローカル D1 にマイグレーションを適用する（適用済みなら何もしない）
// 4. Mac と、同じネットワークの iPhone などから開く URL を表示する
// 5. wrangler dev を全インターフェース（0.0.0.0）で、秘密の値を --env-file で渡して起動する
//
// --no-docker を付けると Mailpit を起動しない。それ以外の引数は wrangler dev にそのまま渡す。
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { homedir, hostname, networkInterfaces } from "node:os";
import { join } from "node:path";
import { consoleTransportNotice } from "../src/dev-origin.ts";
import { changedByExpand, envFileIgnored, secretLeftovers } from "../src/dev-vars.ts";

const PORT = Number(process.env.PORT ?? 8787);
// 実際の秘密の値は、リポジトリ（Claude Code の作業ディレクトリ）の外に置く（README「ローカルで動かす」）
const VARS_DIR = join(homedir(), ".config", "member-auth");
const VARS = join(VARS_DIR, "dev.vars");
/** 画面に出す名前 */
const VARS_LABEL = "~/.config/member-auth/dev.vars";
const EXAMPLE = ".dev.vars.example";
/** 以前の置き場所（リポジトリの直下） */
const OLD_VARS = ".dev.vars";
/** リポジトリの直下に残っている、秘密の値が入りうるファイル（src/dev-vars.ts。同じ名前のディレクトリは除く） */
const leftovers = secretLeftovers(
  readdirSync(".", { withFileTypes: true })
    .filter((d) => d.isFile() || d.isSymbolicLink())
    .map((d) => d.name),
);
const isWin = process.platform === "win32";
const args = process.argv.slice(2);
const noDocker = args.includes("--no-docker");
const wranglerArgs = args.filter((a) => a !== "--no-docker");

const run = (cmd, cmdArgs, label) => {
  const r = spawnSync(cmd, cmdArgs, { stdio: "inherit", shell: isWin });
  if (r.status !== 0) {
    console.error(`\n${label}に失敗しました。`);
    process.exit(r.status ?? 1);
  }
};

// ---------- 1. 秘密の値 ----------

if (leftovers.length) {
  // 直下の .dev.vars だけで、新しい置き場所にまだ無ければ、そのまま移せる（README「秘密の値の置き場所」）
  const movable = leftovers.length === 1 && leftovers[0] === OLD_VARS && !existsSync(VARS);
  console.error(
    [
      `リポジトリの直下に ${leftovers.join("・")} があります。実際の秘密の値は、リポジトリの外の ${VARS_LABEL} に置きます。`,
      movable
        ? "次のコマンドで移してから、もう一度実行してください。"
        : `中身を見て、要る値を ${VARS_LABEL} に移し、直下のファイルを消してから、もう一度実行してください。`,
      ...(movable
        ? [
            "  mkdir -p ~/.config/member-auth && chmod 700 ~/.config/member-auth",
            `  mv ${OLD_VARS} ${VARS_LABEL} && chmod 600 ${VARS_LABEL}`,
          ]
        : []),
    ].join("\n"),
  );
  process.exit(1);
}
if (!existsSync(VARS)) {
  // mode は umask で狭まるうえ、すでにあるディレクトリには効かないので、作ったあとに chmod でそろえる
  mkdirSync(VARS_DIR, { recursive: true, mode: 0o700 });
  chmodSync(VARS_DIR, 0o700);
  const secret = randomBytes(32).toString("base64");
  const text = readFileSync(EXAMPLE, "utf8").replace(/^BETTER_AUTH_SECRET=.*$/m, `BETTER_AUTH_SECRET=${secret}`);
  writeFileSync(VARS, text, { mode: 0o600 });
  chmodSync(VARS, 0o600);
  console.log(
    `${VARS_LABEL} を作りました（BETTER_AUTH_SECRET は自動で生成）。LINE・Google などは必要に応じて書き足してください。\n`,
  );
}
const readVars = (file) =>
  Object.fromEntries(
    readFileSync(file, "utf8")
      .split(/\r?\n/)
      .map((l) => l.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/))
      .filter(Boolean)
      .map((m) => [m[1], m[2].replace(/^(["'])(.*)\1$/, "$2")]),
  );
const vars = readVars(VARS);
// この環境変数が false だと、wrangler は --env-file の値を Worker に渡さず、本番の vars だけで動く（すべて 500 になる）
if (envFileIgnored(process.env.CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV)) {
  console.error(
    `CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV=false のため、wrangler は ${VARS_LABEL} を読みません。この環境変数を外してから、もう一度実行してください。`,
  );
  process.exit(1);
}
if ((vars.BETTER_AUTH_SECRET ?? "").length < 32) {
  console.error(
    `${VARS_LABEL} の BETTER_AUTH_SECRET が空か短すぎます。openssl rand -base64 32 の出力を入れてください。`,
  );
  process.exit(1);
}
// --var MAIL_TRANSPORT:console のように上書きされていればそちらを使う
const varOf = (name) => wranglerArgs.join(" ").match(new RegExp(`${name}:(\\S*)`))?.[1] ?? vars[name];
// メールか SMS のどちらかが Mailpit に届く設定なら、Mailpit を起動する
const transport = [varOf("MAIL_TRANSPORT"), varOf("SMS_TRANSPORT")].includes("mailpit")
  ? "mailpit"
  : varOf("MAIL_TRANSPORT");

// 以前の秘密の値を使い回していると、あとから増えた設定がなく、メール・SMS が届かないことがある。起動の最後に知らせる
const warnings = [];
const missingKeys = Object.keys(readVars(EXAMPLE)).filter((k) => !(k in vars));
if (missingKeys.length) {
  warnings.push(`${VARS_LABEL} に次の設定がありません。${EXAMPLE} を見て書き足してください: ${missingKeys.join(", ")}`);
}
// wrangler は --env-file の値の $NAME・${NAME} を展開し、\$ を $ にする（src/dev-vars.ts）。以前の .dev.vars は書いたとおりに
// 渡していたので、移した値が変わって Worker に渡ることがある。値は出さず、名前だけを知らせる
const changed = changedByExpand(vars);
if (changed.length) {
  warnings.push(
    `${VARS_LABEL} の次の値は、wrangler が $NAME を展開するか \\$ を $ にするので、書いた文字とは違う値が Worker に渡ります（\\$ と書いて $ を渡すつもりなら、そのままでかまいません）。書いたとおりに渡したいときは、README「秘密の値の置き場所」の書き方で直してください: ${changed.join(", ")}`,
  );
}
// 送信方法が console のとき。BASE_URL が localhost でなければ off になることも知らせる（src/dev-origin.ts）
for (const name of ["MAIL_TRANSPORT", "SMS_TRANSPORT"]) {
  if (varOf(name) !== "console") continue;
  const notice = consoleTransportNotice(name, varOf("BASE_URL") ?? "", { varsFile: VARS_LABEL, port: PORT, noDocker });
  if (notice) warnings.push(notice);
}

// ---------- 2. Mailpit ----------

if (transport === "mailpit" && !noDocker) {
  if (spawnSync("docker", ["info"], { stdio: "ignore", shell: isWin }).status !== 0) {
    console.error("Docker が起動していません。Docker Desktop を起動するか、npm run dev:nodocker を使ってください。");
    process.exit(1);
  }
  run("docker", ["compose", "up", "-d", "--wait"], "Mailpit の起動");
} else if (transport === "mailpit" && noDocker) {
  console.warn("Mailpit に届く設定ですが、Mailpit を起動していません。メール・SMS は届きません。\n");
}

// ---------- 3. マイグレーション ----------

run("npx", ["wrangler", "d1", "migrations", "apply", "DB", "--local"], "ローカル D1 のマイグレーション");

// ---------- 4. URL の表示 ----------

/** 既定ルート（実際の Wi-Fi・有線）のインターフェース名。Docker などの仮想ネットワークを除くために使う */
function defaultInterface() {
  if (process.platform !== "darwin") return null;
  const r = spawnSync("route", ["-n", "get", "default"], { encoding: "utf8" });
  return r.stdout?.match(/interface:\s*(\S+)/)?.[1] ?? null;
}

/** iPhone から開くときのアドレス（mDNS 名とプライベート IPv4） */
function lanUrls() {
  const urls = [];
  if (process.platform === "darwin") {
    const r = spawnSync("scutil", ["--get", "LocalHostName"], { encoding: "utf8" });
    if (r.status === 0 && r.stdout.trim()) urls.push(`http://${r.stdout.trim()}.local:${PORT}`);
  } else if (hostname()) {
    urls.push(`http://${hostname().replace(/\.local$/, "")}.local:${PORT}`);
  }
  const ifaces = networkInterfaces();
  const main = defaultInterface();
  const names = main && ifaces[main] ? [main] : Object.keys(ifaces);
  for (const name of names) {
    for (const a of ifaces[name] ?? []) {
      if (a.family === "IPv4" && !a.internal && /^(10\.|172\.(1[6-9]|2\d|3[01])\.|192\.168\.)/.test(a.address)) {
        urls.push(`http://${a.address}:${PORT}`);
      }
    }
  }
  return urls;
}

const lines = [
  `  Mac      : http://localhost:${PORT}`,
  ...lanUrls().map((u, i) => `  ${i === 0 ? "iPhone 等" : "         "}: ${u}`),
];
if (transport === "mailpit" && !noDocker) lines.push("  メール・SMS: http://localhost:8025（Mac で開く）");
console.log(`\n${lines.join("\n")}\n`);
for (const w of warnings) console.warn(`  ⚠ ${w}\n`);
console.log(
  "  ※ iPhone からは http のためパスキーは使えません。LINE・Google ログインも Mac で確かめてください（README 参照）。\n",
);

// ---------- 5. wrangler dev ----------

// --env-file を渡すと、wrangler dev はリポジトリの直下の .dev.vars を読まない。
// --env-file は値をいくつも受け取るので、渡された引数（位置引数を含む）が値に混ざらないよう最後に置く。
// Windows はシェルを通すので、ホームのパスに空白があっても分かれないよう引用符で囲む
const envFile = isWin ? `"${VARS}"` : VARS;
const devArgs = ["wrangler", "dev", "--ip", "0.0.0.0", "--port", String(PORT), ...wranglerArgs, "--env-file", envFile];
const dev = spawn("npx", devArgs, {
  stdio: "inherit",
  shell: isWin,
});
// Ctrl+C は同じプロセスグループの wrangler にも届くので、ここでは終わるのを待つだけにする。
// SIGTERM（kill など）は wrangler に届かないため転送する
process.on("SIGINT", () => {});
process.on("SIGTERM", () => dev.kill("SIGTERM"));
dev.on("exit", (code, signal) => process.exit(code ?? (signal ? 0 : 1)));

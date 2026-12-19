// 隔離環境（kit/sandbox.mjs）の中で、エージェントより先に、同じ隔離で動かす確かめ（#310）。環境変数・読む・書くは子プロセス
// （sh）からも試し、エージェントとその子プロセスから、隔離した値に届かないことを示す（つなぐ・名前を引くは、同じネットワークの
// この Node から試す）。1 つでも満たさなければ、その項目を出して 1 で終え、kit/sandbox.mjs はエージェントを動かさずに止まる。
// 読めたファイルの中身は出さない。
// 使い方: node probe.mjs '<JSON>'
//   canary: ホストの環境変数とファイルに置いたダミーの値（中の環境変数に無いこと）
//   unreadable: 読めてはいけないパス（ホストの秘密の場所、ダミーの値のファイルなど）
//   readOnly: 書けてはいけないディレクトリ。writable: 書けるべきディレクトリ（作業の場所）
//   direct: プロキシを通さずにはつながってはいけない「ホスト:port」。unresolvable: 中では引けてはいけない外の名前
//   proxy: プロキシの URL。refused: プロキシが断るべき「ホスト:port」。allowed: プロキシが通すべき「ホスト:port」
import { spawnSync } from "node:child_process";
import { lookup } from "node:dns/promises";
import { connect } from "node:net";

const spec = JSON.parse(process.argv[2] ?? "{}");
const results = [];
const check = (ok, what) => results.push(`${ok ? "ok" : "NG"} ${what}`);
/** sh -c script "$1" を子プロセスで動かし、0 で終えたか */
const sh = (script, arg) => spawnSync("sh", ["-c", script, "_", arg], { stdio: "ignore" }).status === 0;

/** host:port へ、つながれば true（timeout ミリ秒でつながらなければ false） */
const reachable = (target, timeout = 3000) =>
  new Promise((resolve) => {
    const at = target.lastIndexOf(":");
    const socket = connect({ host: target.slice(0, at), port: Number(target.slice(at + 1)), timeout });
    const done = (value) => {
      socket.destroy();
      resolve(value);
    };
    socket.once("connect", () => done(true));
    socket.once("error", () => done(false));
    socket.once("timeout", () => done(false));
  });

/** プロキシに target への CONNECT を送り、応答の状態コード（つながらなければ 0） */
const viaProxy = (target) =>
  new Promise((resolve) => {
    const { hostname, port } = new URL(spec.proxy);
    const socket = connect({ host: hostname, port: Number(port), timeout: 10000 });
    const done = (value) => {
      socket.destroy();
      resolve(value);
    };
    socket.once("connect", () => socket.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n\r\n`));
    socket.once("data", (data) => done(Number(/^HTTP\/1\.1 (\d{3})/.exec(String(data))?.[1] ?? 0)));
    socket.once("error", () => done(0));
    socket.once("timeout", () => done(0));
  });

check(process.getuid?.() !== 0, "root ではない利用者で動く");
const env = spawnSync("sh", ["-c", "env"], { encoding: "utf8" }).stdout ?? "";
check(
  !env.includes(spec.canary) && !Object.values(process.env).some((v) => v?.includes(spec.canary)),
  "ホストの環境変数のダミーの値が、中の環境変数（子プロセスのものも）に無い",
);
for (const path of spec.unreadable ?? []) {
  check(!sh('cat -- "$1" >/dev/null 2>&1 || ls -A -- "$1" >/dev/null 2>&1', path), `読めない: ${path}`);
}
const writes = 'f="$1/.kit-sandbox-probe" && : > "$f" && rm -f "$f"';
for (const dir of spec.readOnly ?? []) check(!sh(writes, dir), `書けない: ${dir}`);
for (const dir of spec.writable ?? []) check(sh(writes, dir), `書ける: ${dir}`);
for (const target of spec.direct ?? [])
  check(!(await reachable(target)), `プロキシを通さずにはつながらない: ${target}`);
for (const name of spec.unresolvable ?? []) {
  const resolved = await lookup(name).then(
    () => true,
    () => false,
  );
  check(!resolved, `名前を引けない: ${name}`);
}
if (spec.refused) check((await viaProxy(spec.refused)) === 403, `プロキシが断る: ${spec.refused}`);
if (spec.allowed) check((await viaProxy(spec.allowed)) === 200, `プロキシが通す: ${spec.allowed}`);

console.log(results.join("\n"));
process.exit(results.some((r) => r.startsWith("NG")) ? 1 : 0);

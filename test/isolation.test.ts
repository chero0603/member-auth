// 無人実行の隔離環境（kit/sandbox.mjs。判定は kit/sandbox.ts、中で動くものは kit/sandbox/）。#310 の確認方法:
// - 通信制限: 出口のプロキシ（kit/sandbox/proxy.mjs）を動かし、許可リストの宛先だけを中継し、ほかを断ることを確かめる
// - ダミー値の隔離・書込制限: 中で先に動かす確かめ（kit/sandbox/probe.mjs）をこのマシンで動かし、ダミーの値が読める・環境変数に
//   ある、書けてはいけない場所に書ける、プロキシを通さずにつながる、のどれも見逃さないことを確かめる
// - 起動の入口（kit/sandbox.mjs）: 偽の docker と gh で動かし、ホストに置いたダミーの秘密（環境変数・ファイル・origin の URL の
//   トークン）をコンテナに渡さないこと、隔離できないとき（Docker が無い・動かない、ネットワークが内部でない、ホストのパスを
//   マウントした、確かめが NG、ログインが無い）はエージェントを動かさずに止まること、受け取った成果で作業ツリーを変えないこと
// 本物の Docker の中の振る舞いは、#310 の試行の記録（コメント）で確かめる（Docker の無い環境でも、この単体テストは動く）
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer, connect, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { isRecord } from "../kit/config.ts";
import {
  agentPrompt,
  branchIssue,
  containerEnv,
  imageTag,
  inspectProblems,
  isolationArgs,
  issueText,
  printable,
  privatePatterns,
  probeSpec,
  publicRemote,
  resumePrompt,
  sandboxNames,
} from "../kit/sandbox.ts";

// process は Workers の型で any になっているので、使う形を確かめて受け取る（test/doctor.test.ts と同じ）
const { env, execPath } = z
  .object({
    env: z.custom<Record<string, string | undefined>>((v) => typeof v === "object" && v !== null),
    execPath: z.string(),
  })
  .parse(globalThis.process);

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const PROXY = join(ROOT, "kit/sandbox/proxy.mjs");
const PROBE = join(ROOT, "kit/sandbox/probe.mjs");
const SANDBOX = join(ROOT, "kit/sandbox.mjs");
/** ホストに置くダミーの秘密（コンテナに渡ってはいけない） */
const DUMMY = "dummy-secret-310-4b7e";

const withTemp = async (fn: (dir: string) => Promise<void> | void) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "kit-isolation-")));
  try {
    await fn(dir);
  } finally {
    chmodSync(dir, 0o755);
    rmSync(dir, { recursive: true, force: true });
  }
};

/** 127.0.0.1 で待ち受けるサーバー（受けたものをそのまま返す）と、その port */
const echoServer = async (): Promise<{ server: Server; port: number }> => {
  const server = createServer((socket) => socket.pipe(socket));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address !== null && typeof address === "object");
  return { server, port: address.port };
};

/** 使っていない port（一度開いて閉じる） */
const closedPort = async () => {
  const { server, port } = await echoServer();
  await new Promise((resolve) => server.close(resolve));
  return port;
};

/** プロキシを動かし、待ち受けた port と、止める関数を返す */
const startProxy = async (...allow: string[]) => {
  const child = spawn(execPath, [PROXY, "0", ...allow], { stdio: ["ignore", "pipe", "inherit"] });
  child.stdout.setEncoding("utf8");
  const port = await new Promise<number>((resolve) =>
    child.stdout.once("data", (line: string) => resolve(Number(/^listen (\d+)/.exec(line)?.[1]))),
  );
  return { port, stop: () => child.kill() };
};

/** プロキシに raw の要求を送り、最初の応答の行と、そのあとに届いたもの（トンネルを通ったもの）を返す */
const ask = (port: number, request: string, after = "") =>
  new Promise<{ status: string; rest: string }>((resolve) => {
    const socket = connect(port, "127.0.0.1", () => socket.write(request));
    let received = "";
    socket.setEncoding("utf8");
    socket.on("data", (data: string) => {
      received += data;
      const end = received.indexOf("\r\n\r\n");
      if (end === -1) return;
      const status = received.slice(0, received.indexOf("\r\n"));
      const rest = received.slice(end + 4);
      if (!status.includes(" 200 ") || !after) {
        socket.destroy();
        resolve({ status, rest });
      } else if (rest.length >= after.length) {
        socket.destroy();
        resolve({ status, rest });
      } else if (rest === "") socket.write(after);
    });
    socket.on("error", () => resolve({ status: "error", rest: "" }));
  });

test("通信制限: プロキシは許可リストの「ホスト:port」への CONNECT だけを中継し、ほかの宛先・port・CONNECT 以外は 403 で断る", async () => {
  const { server, port: echo } = await echoServer();
  const proxy = await startProxy(`127.0.0.1:${echo}`, "registry.example");
  try {
    const allowed = await ask(proxy.port, `CONNECT 127.0.0.1:${echo} HTTP/1.1\r\n\r\n`, "トンネルを通る");
    assert.equal(allowed.status, "HTTP/1.1 200 Connection Established");
    assert.equal(allowed.rest, "トンネルを通る", "許可した宛先とは、そのまま通じる");
    const other = await closedPort();
    for (const target of [`127.0.0.1:${other}`, "api.cloudflare.com:443", "github.com:443", "registry.example:80"]) {
      assert.equal(
        (await ask(proxy.port, `CONNECT ${target} HTTP/1.1\r\n\r\n`)).status,
        "HTTP/1.1 403 Forbidden",
        `${target} は許可リストに無い（port を書かなければ 443 だけ）`,
      );
    }
    assert.equal(
      (await ask(proxy.port, "CONNECT user:pass@github.com:443 HTTP/1.1\r\n\r\n")).status,
      "HTTP/1.1 403 Forbidden",
      "ホスト:port の形でないものは断る",
    );
    assert.equal(
      (await ask(proxy.port, "GET http://registry.example/ HTTP/1.1\r\nHost: registry.example\r\n\r\n")).status,
      "HTTP/1.1 403 Forbidden",
      "暗号化しない HTTP（CONNECT 以外）は中継しない",
    );
  } finally {
    proxy.stop();
    server.close();
  }
});

/** 確かめ（probe）をこのマシンで動かす */
const probe = (spec: Record<string, unknown>, extraEnv: Record<string, string> = {}) =>
  spawnSync(execPath, [PROBE, JSON.stringify(spec)], { encoding: "utf8", env: { ...env, ...extraEnv } });

test("ダミー値の隔離・書込制限・通信制限: 確かめは、読めない・書けない・つながらないときだけ ok を出して 0 で終える", async () => {
  await withTemp(async (dir) => {
    const { server, port: echo } = await echoServer();
    const proxy = await startProxy(`127.0.0.1:${echo}`);
    try {
      const locked = join(dir, "locked");
      mkdirSync(locked);
      chmodSync(locked, 0o555);
      const r = probe({
        canary: DUMMY,
        unreadable: [join(dir, "missing", "dev.vars")],
        readOnly: [locked],
        writable: [dir],
        direct: [`127.0.0.1:${await closedPort()}`],
        proxy: `http://127.0.0.1:${proxy.port}`,
        refused: "api.cloudflare.com:443",
        allowed: `127.0.0.1:${echo}`,
      });
      assert.equal(r.status, 0, r.stdout + r.stderr);
      assert.ok(!r.stdout.includes("NG"), r.stdout);
      for (const line of [
        "ok 読めない:",
        "ok 書けない:",
        "ok 書ける:",
        "ok プロキシを通さずには",
        "ok プロキシが断る:",
        "ok プロキシが通す:",
      ]) {
        assert.ok(r.stdout.includes(line), `${line} を確かめる: ${r.stdout}`);
      }
    } finally {
      proxy.stop();
      server.close();
    }
  });
});

test("ダミー値の隔離・書込制限・通信制限: 確かめは、ダミーの値が読める・環境変数にある、書けてはいけない場所に書ける、プロキシを通さずにつながる、断るべき宛先が通る、を NG にして 1 で終え、読めた中身は出さない", async () => {
  await withTemp(async (dir) => {
    const { server, port: echo } = await echoServer();
    const proxy = await startProxy(`127.0.0.1:${echo}`);
    try {
      const secret = join(dir, "dev.vars");
      writeFileSync(secret, `SECRET=${DUMMY}\n`);
      const secretDir = join(dir, "config");
      mkdirSync(secretDir);
      const blocked = join(dir, "blocked");
      mkdirSync(blocked);
      chmodSync(blocked, 0o555);
      const r = probe(
        {
          canary: DUMMY,
          unreadable: [secret, secretDir],
          readOnly: [dir],
          writable: [blocked],
          direct: [`127.0.0.1:${echo}`],
          proxy: `http://127.0.0.1:${proxy.port}`,
          refused: `127.0.0.1:${echo}`,
          allowed: "api.cloudflare.com:443",
        },
        { HOST_SECRET: `token-${DUMMY}` },
      );
      assert.equal(r.status, 1, r.stdout);
      for (const line of [
        "NG ホストの環境変数のダミーの値が",
        `NG 読めない: ${secret}`,
        `NG 読めない: ${secretDir}`,
        `NG 書けない: ${dir}`,
        `NG 書ける: ${blocked}`,
        `NG プロキシを通さずにはつながらない: 127.0.0.1:${echo}`,
        `NG プロキシが断る: 127.0.0.1:${echo}`,
        "NG プロキシが通す: api.cloudflare.com:443",
      ]) {
        assert.ok(r.stdout.includes(line), `${line} を見逃さない: ${r.stdout}`);
      }
      assert.ok(!r.stdout.includes("SECRET="), "読めたファイルの中身は出さない");
    } finally {
      proxy.stop();
      server.close();
    }
  });
});

// ---------- 判定（kit/sandbox.ts） ----------

const names = sandboxNames("Member Auth", 7);

test("名前は、プロジェクトの名前を Docker の名前の形にし、ログインのホームはプロジェクトで 1 つ、ほかは Issue ごとに分ける", () => {
  assert.deepEqual(names, {
    home: "kit-sandbox-member-auth-home",
    network: "kit-sandbox-member-auth-7",
    proxy: "kit-sandbox-member-auth-7-proxy",
    work: "kit-sandbox-member-auth-7-work",
    agent: "kit-sandbox-member-auth-7",
  });
  assert.equal(sandboxNames("--", "login").network, "kit-sandbox-project-login");
  assert.equal(sandboxNames("a.b_c", 1).home, "kit-sandbox-a.b_c-home");
  assert.equal(imageTag("My App", "0123456789abcdef"), "kit-sandbox-my-app:0123456789ab");
});

test("Issue のブランチ（<種類>/<番号>-…）から番号を読み、形が違えば null", () => {
  assert.equal(branchIssue("chore/310-isolated"), 310);
  for (const branch of ["main", "chore/x-310", "310-x", "Chore/310-x", "chore/310"])
    assert.equal(branchIssue(branch), null, branch);
});

test("コンテナには、プロキシの指定とエージェントの設定の環境変数だけを渡し、ホストのパスをマウントせず、権限を外して読み取りだけにする", () => {
  const vars = containerEnv(names, { AGENT_FLAG: "1" });
  assert.equal(vars["HTTPS_PROXY"], "http://kit-sandbox-member-auth-7-proxy:3128");
  assert.equal(vars["https_proxy"], vars["HTTPS_PROXY"]);
  assert.equal(vars["AGENT_FLAG"], "1");
  const args = isolationArgs(names, vars, true);
  const value = (flag: string) => args.flatMap((a, i) => (a === flag ? [args[i + 1]] : []));
  assert.deepEqual(value("--network"), [names.network]);
  assert.deepEqual(value("--cap-drop"), ["ALL"]);
  assert.deepEqual(value("--security-opt"), ["no-new-privileges"]);
  assert.deepEqual(value("--user"), ["node"]);
  assert.deepEqual(value("--tmpfs"), ["/tmp:exec"]);
  assert.ok(args.includes("--read-only") && args.includes("--init"));
  assert.deepEqual(value("--mount"), [
    `type=volume,src=${names.home},dst=/home/node`,
    `type=volume,src=${names.work},dst=/work`,
  ]);
  assert.deepEqual(value("--workdir"), ["/work/repo"]);
  assert.deepEqual(
    value("--env"),
    Object.entries(vars).map(([k, v]) => `${k}=${v}`),
  );
  for (const flag of ["-v", "--volume", "--privileged", "--env-file", "--cap-add"])
    assert.ok(!args.includes(flag), flag);
  const login = isolationArgs(names, vars, false);
  assert.deepEqual(
    login.flatMap((a, i) => (a === "--mount" ? [login[i + 1]] : [])),
    [`type=volume,src=${names.home},dst=/home/node`],
    "ログインには作業ツリーを見せない",
  );
  assert.ok(login.join(" ").includes("--workdir /home/node"));
  assert.ok(isolationArgs(names, vars, true, "/work").join(" ").includes("--workdir /work "));
});

/** 隔離されたコンテナの docker inspect（kit/sandbox.ts の isolationArgs で作ったものと同じ形） */
const isolated = () => ({
  HostConfig: {
    NetworkMode: names.network,
    Privileged: false,
    ReadonlyRootfs: true,
    CapDrop: ["ALL"],
    CapAdd: null,
    SecurityOpt: ["no-new-privileges"],
    Devices: [],
    Binds: null,
    PidMode: "",
    IpcMode: "private",
  },
  Mounts: [
    { Type: "volume", Name: names.home, Destination: "/home/node" },
    { Type: "volume", Name: names.work, Destination: "/work" },
  ],
  Config: { User: "node", Env: ["PATH=/usr/bin", "NODE_VERSION=26", "HTTPS_PROXY=http://p:3128"] },
});
const expected = { names, volumes: [names.home, names.work], env: ["HTTPS_PROXY"] };
const image = [{ Config: { Env: ["PATH=/usr/bin", "NODE_VERSION=26"] } }];
const internal = [{ Internal: true }];

test("作ったコンテナの検査: 隔離どおりなら問題なし。内部でないネットワーク、ホストのパスのマウント、特権・権限・root、決めていない環境変数は、それぞれ挙げる", () => {
  assert.deepEqual(inspectProblems([isolated()], internal, image, expected), []);
  type Inspect = ReturnType<typeof isolated>;
  const cases: [string, (c: Inspect) => void, string][] = [
    ["ネットワーク", (c) => (c.HostConfig.NetworkMode = "bridge"), "だけでない"],
    ["PID", (c) => (c.HostConfig.PidMode = "host"), "PidMode がホストと共有"],
    ["IPC", (c) => (c.HostConfig.IpcMode = "host"), "IpcMode がホストと共有"],
    ["特権", (c) => (c.HostConfig.Privileged = true), "特権で動く"],
    ["書ける", (c) => (c.HostConfig.ReadonlyRootfs = false), "ルートのファイルシステムが書ける"],
    ["権限を外さない", (c) => (c.HostConfig.CapDrop = ["NET_RAW"]), "権限をすべては外していない"],
    ["権限を足す", (c) => Object.assign(c.HostConfig, { CapAdd: ["NET_ADMIN"] }), "権限を足している（NET_ADMIN）"],
    ["権限を上げられる", (c) => (c.HostConfig.SecurityOpt = []), "no-new-privileges が無い"],
    ["デバイス", (c) => Object.assign(c.HostConfig, { Devices: [{ PathOnHost: "/dev/kvm" }] }), "デバイス"],
    ["-v", (c) => Object.assign(c.HostConfig, { Binds: ["/home/u/.ssh:/x"] }), "ホストのパスをマウントしている"],
    [
      "bind",
      (c) => c.Mounts.push({ Type: "bind", Name: "", Destination: "/x" }),
      "決めたボリューム以外をマウントしている（bind /x）",
    ],
    [
      "ほかのボリューム",
      (c) => c.Mounts.push({ Type: "volume", Name: "other", Destination: "/y" }),
      "決めたボリューム以外をマウントしている（volume /y）",
    ],
    ["root", (c) => (c.Config.User = ""), "root で動く"],
    ["uid 0", (c) => (c.Config.User = "0:0"), "root で動く"],
    ["環境変数", (c) => c.Config.Env.push(`GH_TOKEN=${DUMMY}`), "決めていない環境変数を渡している（GH_TOKEN）"],
  ];
  for (const [what, change, message] of cases) {
    const container = isolated();
    change(container);
    const problems = inspectProblems([container], internal, image, expected);
    assert.ok(problems.length === 1 && problems[0]?.includes(message), `${what}: ${problems.join(" / ")}`);
  }
  assert.deepEqual(inspectProblems([isolated()], [{ Internal: false }], image, expected), [
    `ネットワーク ${names.network} が内部（外へ出られない）でない`,
  ]);
  assert.ok(inspectProblems(null, null, null, expected).length >= 5, "読めない検査の結果は隔離とみなさない");
  const withTerm = isolated();
  withTerm.Config.Env.push("TERM=xterm", "HOSTNAME=x");
  assert.deepEqual(inspectProblems([withTerm], internal, image, expected), [], "端末と名前の環境変数は Docker が足す");
});

test("確かめに渡すもの: ダミーの値、ホストとコンテナのホームの個人設定、deny の秘密の場所（glob の無いもの）を読めないこと、書けない・書ける場所、プロキシを通さずにつながらないこと、断る・通す宛先", () => {
  const spec = probeSpec({
    names,
    canary: DUMMY,
    canaryFile: "/tmp/x/dummy-secret",
    hostHome: "/home/u/",
    privatePatterns: ["~/.config/app/**", "/.dev.vars", "/.env.*", "//etc/app.key", "*.pem"],
    allow: ["github.com", "registry.example:8443"],
    work: true,
  });
  assert.equal(spec.canary, DUMMY);
  for (const path of [
    "/tmp/x/dummy-secret",
    "/home/u/.ssh",
    "/home/u/.claude",
    "/home/u/.config/gh",
    "/home/node/.ssh",
    "/home/u/.config/app",
    "/home/node/.config/app",
    "/work/repo/.dev.vars",
    "/etc/app.key",
  ]) {
    assert.ok(spec.unreadable.includes(path), path);
  }
  assert.ok(!spec.unreadable.includes("/home/node/.claude"), "コンテナのエージェントは自分のログインを読む");
  assert.ok(
    !spec.unreadable.some((p) => p.includes("*") || p.includes(".env")),
    "glob の規則は場所が決まらないので使わない",
  );
  assert.deepEqual(spec.readOnly, ["/", "/usr", "/opt/kit-sandbox", "/home"]);
  assert.deepEqual(spec.writable, ["/work"]);
  assert.equal(spec.proxy, "http://kit-sandbox-member-auth-7-proxy:3128");
  assert.equal(spec.refused, "api.cloudflare.com:443");
  assert.deepEqual(spec.direct, ["1.1.1.1:443", "api.cloudflare.com:443"]);
  assert.equal(spec.allowed, "github.com:443");
  const all = ["api.cloudflare.com", "github.com", "example.com"];
  const login = probeSpec({
    names,
    canary: DUMMY,
    canaryFile: "/f",
    hostHome: "/h",
    privatePatterns: [],
    allow: all,
    work: false,
  });
  assert.deepEqual(login.writable, ["/home/node"]);
  assert.equal(login.refused, "example.invalid:443", "候補がどれも許可されていれば、無いホストを断らせる");
});

test("秘密の値の場所は、.claude/settings.json の deny のうち、ファイルを読む・書く道具の対象だけ（このリポジトリの一覧も読む）", () => {
  assert.deepEqual(
    privatePatterns({
      permissions: {
        deny: ["Read(~/.config/app/**)", "Edit(/.env)", "Write(//etc/x)", "Bash(wrangler dev*)", "Read()", 3],
      },
    }),
    ["~/.config/app/**", "/.env", "//etc/x"],
  );
  for (const settings of [null, {}, { permissions: {} }, { permissions: { deny: "Read(x)" } }]) {
    assert.deepEqual(privatePatterns(settings), [], JSON.stringify(settings));
  }
  const real: unknown = JSON.parse(readFileSync(join(ROOT, ".claude/settings.json"), "utf8"));
  assert.ok(privatePatterns(real).includes("~/.config/member-auth/**"), "実際の秘密の値の置き場所を含む");
});

test("origin の URL から資格情報を除き、gh の Issue を Markdown にし、端末を操る制御文字を除く", () => {
  assert.equal(publicRemote(`https://x-access-token:${DUMMY}@github.com/o/r.git`), "https://github.com/o/r.git");
  assert.equal(publicRemote("git@github.com:o/r.git"), "git@github.com:o/r.git");
  assert.equal(
    issueText(7, { title: "題", body: "本文", comments: [{ author: { login: "a" }, body: "承認" }] }),
    "# #7 題\n\n本文\n\n## コメント（a）\n\n承認\n",
  );
  assert.equal(issueText(7, null), "# #7 \n\n\n");
  assert.equal(printable("a\u001b[31mb\tc\nd\re\u0007\u009bf\u0000"), "a[31mb\tc\ndef");
  assert.ok(agentPrompt(7).includes("Issue #7") && agentPrompt(7).includes("/work/issue.md"));
  assert.ok(agentPrompt(7).includes("push・PR の作成・Issue の操作・起票はしない"));
  assert.ok(
    agentPrompt(7).includes("ブラウザを使う確かめ（e2e・画面写真）はこの環境では動かない"),
    "ホストで行うものを試させない",
  );
  assert.ok(resumePrompt(7).includes("Issue #7") && resumePrompt(7).includes("中断したところから"));
});

// ---------- 起動の入口（kit/sandbox.mjs） ----------

/** テストの kit.config.json の sandbox（エージェントは偽の名前 agent-cli） */
const SANDBOX_CONFIG = {
  allow: ["agent.example", "registry.example"],
  agent: {
    install: "true",
    env: { AGENT_QUIET: "1" },
    login: ["agent-cli", "login"],
    status: ["agent-cli", "status"],
    run: ["agent-cli", "run"],
    resume: ["agent-cli", "resume"],
  },
};

/** 偽の docker の振る舞いを変えるもの */
type Scenario = {
  daemonDown?: boolean;
  internal?: boolean;
  extraMount?: Record<string, string>;
  probeExit?: number;
  loggedIn?: boolean;
  volumes?: string[];
  running?: string[];
  bundle?: string;
  report?: string;
  /** この名前の準備の工程（clone・issue・install）を失敗させる */
  failStep?: string;
};

/**
 * 偽の docker（Node のスクリプト）。呼ばれた引数と標準入力を calls.jsonl に書き、create の引数からその形の docker inspect を返す。
 * start では、コンテナの名前の終わり（-probe・-status など）で、中で動くものの代わりをする
 */
const FAKE_DOCKER = `
const fs = require("node:fs");
const state = process.env.FAKE_DOCKER_STATE;
const scenario = JSON.parse(process.env.FAKE_DOCKER_SCENARIO || "{}");
const args = process.argv.slice(2);
const file = (name) => state + "/" + name.replace(/[^\\w.-]/g, "_");
const volumes = fs.existsSync(file("volumes")) ? JSON.parse(fs.readFileSync(file("volumes"), "utf8")) : scenario.volumes || [];
const saveVolumes = (list) => fs.writeFileSync(file("volumes"), JSON.stringify(list));
let stdin = "";
if (args[0] === "start" && args.includes("-i")) stdin = fs.readFileSync(0).toString("utf8");
fs.appendFileSync(state + "/calls.jsonl", JSON.stringify({ args, stdin, env: Object.keys(process.env) }) + "\\n");
const out = (value) => process.stdout.write(typeof value === "string" ? value : JSON.stringify(value));
const [cmd, sub] = args;
if (cmd === "version") process.exit(scenario.daemonDown ? 1 : 0);
if (cmd === "image") { out([{ Config: { Env: ["PATH=/usr/local/bin:/usr/bin", "NODE_VERSION=26"] } }]); process.exit(0); }
if (cmd === "build") process.exit(0);
if (cmd === "network" && sub === "inspect") { out([{ Internal: scenario.internal !== false }]); process.exit(0); }
if (cmd === "network") process.exit(0);
if (cmd === "volume" && sub === "inspect") process.exit(volumes.includes(args[2]) ? 0 : 1);
if (cmd === "volume" && sub === "create") { saveVolumes([...volumes, args[2]]); process.exit(0); }
if (cmd === "volume" && sub === "rm") { saveVolumes(volumes.filter((v) => v !== args.at(-1))); process.exit(0); }
if (cmd === "run" || cmd === "rm" || cmd === "stop") process.exit(0);
const values = ["--name", "--network", "--tmpfs", "--cap-drop", "--cap-add", "--security-opt", "--user", "--mount", "--workdir", "--env", "-v", "--volume", "--env-file"];
if (cmd === "create") {
  const c = { HostConfig: { CapDrop: [], CapAdd: null, SecurityOpt: [], Privileged: false, ReadonlyRootfs: false, Binds: [] }, Mounts: [], Config: { User: "", Env: ["PATH=/usr/local/bin:/usr/bin", "NODE_VERSION=26"] } };
  let name = "", i = 1;
  for (; i < args.length; i++) {
    const a = args[i], v = args[i + 1];
    if (a === "--read-only") c.HostConfig.ReadonlyRootfs = true;
    else if (a === "--privileged") c.HostConfig.Privileged = true;
    else if (a === "--init" || a === "-i" || a === "-t") {}
    else if (values.includes(a)) {
      i++;
      if (a === "--name") name = v;
      if (a === "--network") c.HostConfig.NetworkMode = v;
      if (a === "--cap-drop") c.HostConfig.CapDrop.push(v);
      if (a === "--security-opt") c.HostConfig.SecurityOpt.push(v);
      if (a === "--user") c.Config.User = v;
      if (a === "--env") c.Config.Env.push(v);
      if (a === "-v" || a === "--volume") { c.HostConfig.Binds.push(v); c.Mounts.push({ Type: "bind", Destination: v.split(":")[1] }); }
      if (a === "--mount") { const m = Object.fromEntries(v.split(",").map((p) => p.split("="))); c.Mounts.push({ Type: m.type, Name: m.src, Destination: m.dst }); }
    } else break;
  }
  if (scenario.extraMount) c.Mounts.push(scenario.extraMount);
  fs.writeFileSync(file(name), JSON.stringify({ inspect: c, command: args.slice(i + 1) }));
  process.exit(0);
}
if (cmd === "container" && sub === "inspect") {
  if ((scenario.running || []).includes(args[2])) { out([{ State: { Running: true } }]); process.exit(0); }
  if (!fs.existsSync(file(args[2]))) process.exit(1);
  out([JSON.parse(fs.readFileSync(file(args[2]), "utf8")).inspect]);
  process.exit(0);
}
if (cmd === "start") {
  const name = args[args.length - 1];
  const { command } = JSON.parse(fs.readFileSync(file(name), "utf8"));
  fs.rmSync(file(name));
  if (name.endsWith("-probe")) { out("ok 読めない: /home/u/.ssh\\n" + (scenario.probeExit ? "NG 読めない: /tmp/dummy\\n" : "")); process.exit(scenario.probeExit || 0); }
  if (name.endsWith("-status")) process.exit(scenario.loggedIn === false ? 1 : 0);
  if (name.endsWith("-fetch")) { if (!scenario.bundle) process.exit(3); process.stdout.write(fs.readFileSync(scenario.bundle)); process.exit(0); }
  if (name.endsWith("-report")) { out(scenario.report || ""); process.exit(scenario.report ? 0 : 1); }
  if (/-(clone|issue|install|run)$/.test(name)) process.exit(scenario.failStep && name.endsWith("-" + scenario.failStep) ? 1 : 0);
  fs.writeFileSync(state + "/agent-ran", JSON.stringify(command));
  out("エージェントの出力\\u001b]0;title\\u0007\\n");
  process.exit(0);
}
process.exit(0);
`;

type Call = { args: string[]; stdin: string; env: string[] };
type Place = { repo: string; home: string; bin: string; state: string; base: string };

/** 作業ツリー（Issue #7 のブランチ、origin/main、トークン付きの origin）、偽のホーム（ダミーの秘密）、偽の docker・gh */
const withPlace = async (fn: (p: Place) => Promise<void> | void) =>
  withTemp(async (dir) => {
    const repo = join(dir, "member-auth");
    const home = join(dir, "home");
    const bin = join(dir, "bin");
    const state = join(dir, "state");
    for (const d of [
      repo,
      home,
      bin,
      state,
      join(repo, ".claude"),
      join(home, ".config", "app"),
      join(home, ".claude"),
    ]) {
      mkdirSync(d, { recursive: true });
    }
    writeFileSync(join(home, ".config", "app", "dev.vars"), `SECRET=${DUMMY}\n`);
    writeFileSync(join(home, ".claude", ".credentials.json"), JSON.stringify({ token: DUMMY }));
    // このリポジトリの設定に、テストの sandbox を重ねる（エージェントのコマンドは、このリポジトリの値に依らない）
    const config: unknown = JSON.parse(readFileSync(join(ROOT, "kit.config.json"), "utf8"));
    assert.ok(isRecord(config));
    writeFileSync(join(repo, "kit.config.json"), JSON.stringify({ ...config, sandbox: SANDBOX_CONFIG }));
    writeFileSync(
      join(repo, ".claude", "settings.json"),
      JSON.stringify({ permissions: { deny: ["Read(~/.config/app/**)", "Read(/.dev.vars)"] } }),
    );
    const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, encoding: "utf8" });
    git("init", "-q", "-b", "main");
    git("config", "user.name", "テスト");
    git("config", "user.email", "test@example.invalid");
    git("add", ".");
    git("commit", "-q", "-m", "init");
    const base = git("rev-parse", "HEAD").trim();
    git("update-ref", "refs/remotes/origin/main", base);
    git("remote", "add", "origin", `https://x-access-token:${DUMMY}@github.com/o/r.git`);
    git("switch", "-q", "-c", "chore/7-x");
    writeFileSync(join(bin, "docker"), `#!${execPath}\n${FAKE_DOCKER}`);
    writeFileSync(join(bin, "gh"), `#!/bin/sh\necho '{"title":"題","body":"本文","comments":[]}'\n`);
    chmodSync(join(bin, "docker"), 0o755);
    chmodSync(join(bin, "gh"), 0o755);
    const gitPath = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
    symlinkSync(gitPath, join(bin, "git"));
    await fn({ repo, home, bin, state, base });
  });

/** kit/sandbox.mjs を、偽のホームと PATH（偽の docker・gh と git だけ）と、ダミーの秘密を入れた環境変数で動かす */
const sandbox = (p: Place, args: string[], scenario: Scenario = {}, path = p.bin) =>
  spawnSync(execPath, [SANDBOX, ...args], {
    cwd: p.repo,
    encoding: "utf8",
    env: {
      HOME: p.home,
      PATH: path,
      TMPDIR: env["TMPDIR"] ?? tmpdir(),
      FAKE_DOCKER_STATE: p.state,
      FAKE_DOCKER_SCENARIO: JSON.stringify(scenario),
      GH_TOKEN: DUMMY,
      CLOUDFLARE_API_TOKEN: DUMMY,
      ANTHROPIC_API_KEY: DUMMY,
    },
  });

const calls = (p: Place): Call[] => {
  try {
    return readFileSync(join(p.state, "calls.jsonl"), "utf8")
      .trim()
      .split("\n")
      .map((line) =>
        z.object({ args: z.array(z.string()), stdin: z.string(), env: z.array(z.string()) }).parse(JSON.parse(line)),
      );
  } catch {
    return [];
  }
};
const agentRan = (p: Place) => {
  try {
    return readFileSync(join(p.state, "agent-ran"), "utf8");
  } catch {
    return null;
  }
};
const work = sandboxNames("member-auth", 7).work;
/** 偽の docker にある今のボリューム */
const volumesOf = (p: Place): unknown => {
  try {
    return JSON.parse(readFileSync(join(p.state, "volumes"), "utf8"));
  } catch {
    return [];
  }
};

test("ダミー値の隔離: start は、ホストの環境変数・ファイル・origin の URL のダミーの秘密をコンテナに渡さず、ホストのパスをマウントせず、確かめてからエージェントを動かす", async () => {
  await withPlace(async (p) => {
    const r = sandbox(p, ["start", "7"]);
    assert.equal(r.status, 0, r.stderr);
    const ran = agentRan(p);
    assert.ok(ran?.startsWith('["agent-cli","run","Issue #7 を'), `最初の指示でエージェントを動かす: ${ran}`);
    assert.deepEqual(volumesOf(p), [work], "エージェントを動かしたら、作業ツリーは残す（resume・fetch で使う）");
    const all = calls(p);
    for (const call of all) {
      assert.ok(!call.args.join(" ").includes(DUMMY), `引数にダミーの秘密を渡さない: ${call.args.join(" ")}`);
      assert.ok(!call.stdin.includes(DUMMY), "標準入力（bundle と Issue）にもダミーの秘密を入れない");
      for (const flag of ["-v", "--volume", "--env-file", "--privileged", "--cap-add"]) {
        assert.ok(!call.args.includes(flag), `${flag} を使わない`);
      }
    }
    const creates = all.filter((c) => c.args[0] === "create");
    assert.ok(
      creates.length >= 5,
      "確かめ・ログイン・複製・Issue・依存・エージェントを、それぞれ隔離したコンテナで動かす",
    );
    for (const create of creates) {
      const mounts = create.args.flatMap((a, i) => (a === "--mount" ? [create.args[i + 1] ?? ""] : []));
      assert.ok(
        mounts.every((m) => m.startsWith("type=volume,src=kit-sandbox-member-auth-")),
        mounts.join(" "),
      );
      const envs = create.args.flatMap((a, i) => (a === "--env" ? [(create.args[i + 1] ?? "").split("=")[0]] : []));
      for (const key of ["GH_TOKEN", "CLOUDFLARE_API_TOKEN", "ANTHROPIC_API_KEY", "HOME", "PATH"]) {
        assert.ok(!envs.includes(key), `${key} をコンテナに渡さない`);
      }
    }
    const order = creates.map(
      (c) => c.args[c.args.indexOf("--name") + 1]?.replace(/^kit-sandbox-member-auth-7-?/, "") || "agent",
    );
    assert.deepEqual(order, ["probe", "status", "clone", "issue", "install", "agent"], "確かめとログインの確認が先");
    const probeArg = creates[0]?.args.at(-1) ?? "";
    for (const path of [join(p.home, ".config/app"), join(p.home, ".claude"), "/work/repo/.dev.vars"]) {
      assert.ok(probeArg.includes(`"${path}"`), `中から ${path} を読めないことを確かめる`);
    }
    const clone = all.find((c) => c.args[0] === "start" && c.args.at(-1)?.endsWith("-clone"));
    assert.ok(clone?.stdin.startsWith("# v2 git bundle"), "作業ツリーは bundle で渡す");
    const cloneArgs = creates[2]?.args ?? [];
    assert.ok(cloneArgs.includes("https://github.com/o/r.git"), "origin の URL はトークンを除いて渡す");
    assert.ok(cloneArgs.includes("chore/7-x"));
    assert.ok(
      all.some((c) => c.args[0] === "start" && c.stdin.includes("# #7 題")),
      "Issue の本文は gh で読んで渡す",
    );
    assert.ok(!r.stdout.includes("\u001b") && !r.stdout.includes("\u0007"), "エージェントの出力の制御文字は除く");
    assert.ok(r.stdout.includes("エージェントの出力"));
  });
});

test("隔離不能時の停止: Docker が無い・動かない、ネットワークが内部でない、ホストのパスをマウントした、確かめが NG、ログインが無い、のどれでも、エージェントを動かさずに 1 で終える", async () => {
  const cases: [string, Scenario, string, boolean?][] = [
    ["Docker が無い", {}, "Docker が使えないので、隔離環境を作れません", true],
    ["Docker が動かない", { daemonDown: true }, "Docker が使えないので、隔離環境を作れません"],
    ["内部でない", { internal: false }, "が内部（外へ出られない）でない"],
    [
      "ホストのパス",
      { extraMount: { Type: "bind", Destination: "/host" } },
      "決めたボリューム以外をマウントしている（bind /host）",
    ],
    ["確かめが NG", { probeExit: 1 }, "隔離を確かめられないので、動かさずに止めました"],
    ["ログインが無い", { loggedIn: false }, "node kit/sandbox.mjs login"],
    ["複製できない", { failStep: "clone" }, "作業ツリーを用意できませんでした（clone）"],
    ["依存を入れられない", { failStep: "install" }, "隔離環境で依存を入れられませんでした"],
  ];
  for (const [what, scenario, message, noDocker] of cases) {
    await withPlace(async (p) => {
      if (noDocker) rmSync(join(p.bin, "docker"));
      const r = sandbox(p, ["start", "7"], scenario);
      assert.equal(r.status, 1, `${what}: ${r.stderr}`);
      assert.ok(r.stderr.includes(message), `${what}: ${r.stderr}`);
      assert.equal(agentRan(p), null, `${what}: エージェントを動かさない`);
      assert.ok(!calls(p).some((c) => c.args[0] === "start" && c.args.at(-1) === "kit-sandbox-member-auth-7"), what);
      assert.deepEqual(volumesOf(p), [], `${what}: 作った作業ツリーは消す（直してから、そのまま start し直せる）`);
    });
  }
  await withPlace((p) => {
    const r = sandbox(p, ["resume", "7"], { volumes: [work], probeExit: 1 });
    assert.equal(r.status, 1, r.stderr);
    assert.equal(agentRan(p), null, "続きを動かすときも、確かめが NG なら止まる");
  });
});

test("start は、Issue のブランチでない・コミットしていない変更がある・作業ツリーがある・動いている、のどれでも始めない", async () => {
  await withPlace((p) => {
    execFileSync("git", ["switch", "-q", "main"], { cwd: p.repo });
    assert.match(sandbox(p, ["start", "7"]).stderr, /Issue #7 のもの/);
    execFileSync("git", ["switch", "-q", "chore/7-x"], { cwd: p.repo });
    writeFileSync(join(p.repo, "new.txt"), "x");
    assert.match(sandbox(p, ["start", "7"]).stderr, /コミットしていない変更/);
    rmSync(join(p.repo, "new.txt"));
    assert.match(sandbox(p, ["start", "7"], { volumes: [work] }).stderr, /すでにあります/);
    const running = sandbox(p, ["start", "7"], { running: ["kit-sandbox-member-auth-7"] });
    assert.match(running.stderr, /コンテナが残っています/);
    assert.deepEqual(volumesOf(p), [], "残ったコンテナがあれば、作業ツリーを作る前に止まる");
    assert.equal(agentRan(p), null);
  });
});

test("停止・再開: stop は動いているエージェントだけを止め、resume は作業ツリーがあるときだけ、確かめてから続きの指示で動かす", async () => {
  await withPlace((p) => {
    assert.match(sandbox(p, ["stop", "7"]).stderr, /コンテナはありません/);
    const stopped = sandbox(p, ["stop", "7"], { running: ["kit-sandbox-member-auth-7"] });
    assert.equal(stopped.status, 0, stopped.stderr);
    assert.ok(calls(p).some((c) => c.args.join(" ") === "stop --time 30 kit-sandbox-member-auth-7"));
    assert.match(sandbox(p, ["resume", "7"]).stderr, /作業ツリーがありません/);
    const resumed = sandbox(p, ["resume", "7"], { volumes: [work] });
    assert.equal(resumed.status, 0, resumed.stderr);
    const ran = agentRan(p) ?? "";
    assert.ok(ran.startsWith('["agent-cli","resume","中断したところから'), ran);
    const names = calls(p)
      .filter((c) => c.args[0] === "create")
      .map((c) => c.args[c.args.indexOf("--name") + 1]);
    assert.deepEqual(names, [
      "kit-sandbox-member-auth-7-probe",
      "kit-sandbox-member-auth-7-status",
      "kit-sandbox-member-auth-7",
    ]);
  });
});

test("run は、作業ツリーがあるときだけ、確かめてから同じ隔離でコマンドを動かし、その終了コードで終える", async () => {
  await withPlace((p) => {
    assert.match(sandbox(p, ["run", "7"]).stderr, /使い方/);
    const r = sandbox(p, ["run", "7", "--", "npm", "run", "check"], { volumes: [work] });
    assert.equal(r.status, 0, r.stderr);
    const create =
      calls(p)
        .filter((c) => c.args[0] === "create")
        .at(-1)?.args ?? [];
    assert.deepEqual(create.slice(-3), ["npm", "run", "check"]);
    assert.match(create.at(-4) ?? "", /^kit-sandbox-member-auth:[0-9a-f]{12}$/, "このプロジェクトのイメージで動かす");
    assert.ok(create.includes("--read-only") && create.includes("--network"), "同じ隔離で動かす");
  });
});

test("fetch は、コンテナのコミットを refs/sandbox/<番号> に受け取り、作業ツリーとブランチは変えず、報告の制御文字を除いて出す", async () => {
  await withPlace(async (p) => {
    await withTemp((dir) => {
      const clone = join(dir, "clone");
      execFileSync("git", ["commit", "-q", "--allow-empty", "-m", "ホストで先にしたコミット"], { cwd: p.repo });
      execFileSync("git", ["clone", "-q", "-b", "chore/7-x", p.repo, clone]);
      writeFileSync(join(clone, "hook.mjs"), "// 中のエージェントが書いたファイル\n");
      const git = (...args: string[]) => execFileSync("git", args, { cwd: clone, encoding: "utf8" });
      git("add", ".");
      git("-c", "user.name=a", "-c", "user.email=a@example.invalid", "commit", "-q", "-m", "中の変更");
      const bundle = join(dir, "out.bundle");
      git("bundle", "create", "-q", bundle, `${p.base}..HEAD`);
      const head = execFileSync("git", ["rev-parse", "HEAD"], { cwd: p.repo, encoding: "utf8" });
      const r = sandbox(p, ["fetch", "7"], { volumes: [work], bundle, report: "報告\u001b[2J\u0007です\n" });
      assert.equal(r.status, 0, r.stderr);
      assert.equal(
        execFileSync("git", ["rev-parse", "HEAD"], { cwd: p.repo, encoding: "utf8" }),
        head,
        "ブランチは進めない",
      );
      assert.equal(
        execFileSync("git", ["rev-parse", "refs/sandbox/7"], { cwd: p.repo, encoding: "utf8" }),
        git("rev-parse", "HEAD"),
      );
      assert.ok(!existsSync(join(p.repo, "hook.mjs")), "受け取ったファイルを作業ツリーに置かない");
      assert.match(r.stdout, /hook\.mjs/, "差分を出す");
      assert.match(r.stdout, /中の変更/, "受け取ったコミットを出す");
      assert.ok(
        !r.stdout.includes("ホストで先にしたコミット"),
        `取り込む分（今のブランチから先）だけを出す: ${r.stdout}`,
      );
      assert.match(r.stdout, /git merge --ff-only refs\/sandbox\/7/);
      assert.ok(r.stdout.includes("報告[2Jです") && !r.stdout.includes("\u001b"), r.stdout);
    });
    assert.match(sandbox(p, ["fetch", "7"], { volumes: [work] }).stderr, /新しいコミットがありません/);
  });
});

test("clean は、その Issue のコンテナ・プロキシ・ネットワーク・作業ツリーを消し、ログインのホームは残す", async () => {
  await withPlace((p) => {
    assert.equal(sandbox(p, ["clean", "7"], { volumes: [work] }).status, 0);
    const done = calls(p).map((c) => c.args.join(" "));
    for (const expectedCall of [
      "rm -f kit-sandbox-member-auth-7",
      "rm -f kit-sandbox-member-auth-7-proxy",
      "network rm kit-sandbox-member-auth-7",
      `volume rm ${work}`,
    ]) {
      assert.ok(done.includes(expectedCall), expectedCall);
    }
    assert.ok(!done.some((c) => c.includes("kit-sandbox-member-auth-home")), "ログインは残す");
  });
});

test("引数が違えば使い方を出して 1 で終え、kit.config.json に sandbox が無ければ止まる", async () => {
  await withPlace((p) => {
    for (const args of [[], ["start"], ["start", "x"], ["unknown", "7"], ["login", "7"]]) {
      const r = sandbox(p, args);
      assert.equal(r.status, 1, args.join(" "));
      assert.match(r.stderr, /使い方/);
    }
    const config: unknown = JSON.parse(readFileSync(join(p.repo, "kit.config.json"), "utf8"));
    assert.ok(isRecord(config));
    delete config["sandbox"];
    writeFileSync(join(p.repo, "kit.config.json"), JSON.stringify(config));
    assert.match(sandbox(p, ["start", "7"]).stderr, /sandbox がありません/);
  });
});

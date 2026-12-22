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
  dependencyChanges,
  hookChanges,
  isolationArgs,
  issueText,
  localEndpoint,
  networkCreateArgs,
  networkProblems,
  printable,
  privatePatterns,
  probeSpec,
  projectName,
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
      const locked = join(dir, "locked-NG"); // パス中の NG は失敗を表さない
      mkdirSync(locked);
      chmodSync(locked, 0o555);
      const r = probe({
        canary: DUMMY,
        unreadable: [join(dir, "missing", "dev.vars")],
        readOnly: [locked],
        writable: [dir],
        direct: [`127.0.0.1:${await closedPort()}`],
        unresolvable: ["kit-sandbox-probe.invalid"],
        proxy: `http://127.0.0.1:${proxy.port}`,
        refused: "api.cloudflare.com:443",
        allowed: `127.0.0.1:${echo}`,
      });
      assert.equal(r.status, 0, r.stdout + r.stderr);
      assert.doesNotMatch(r.stdout, /^NG /m);
      for (const line of [
        "ok 読めない:",
        "ok 書けない:",
        "ok 書ける:",
        "ok プロキシを通さずには",
        "ok 名前を引けない: kit-sandbox-probe.invalid",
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

test("ダミー値の隔離・書込制限・通信制限: 確かめは、ダミーの値が読める・環境変数にある、書けてはいけない場所に書ける、プロキシを通さずにつながる・名前を引ける、断るべき宛先が通る、を NG にして 1 で終え、読めた中身は出さない", async () => {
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
          unresolvable: ["localhost"],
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
        "NG 名前を引けない: localhost",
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

test("名前は、プロジェクトの名前を Docker の名前の形にし、ログインのホームはプロジェクトで 1 つ、ほかは Issue ごとに分ける（作業ツリーの場所も。エージェントが続ける会話を、作業の場所で選ぶため）", () => {
  assert.deepEqual(names, {
    home: "kit-sandbox-member-auth-home",
    network: "kit-sandbox-member-auth-7",
    proxy: "kit-sandbox-member-auth-7-proxy",
    work: "kit-sandbox-member-auth-7-work",
    agent: "kit-sandbox-member-auth-7",
    repo: "/work/issue-7",
  });
  assert.equal(sandboxNames("Member Auth", 8).repo, "/work/issue-8");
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
  assert.deepEqual(value("--workdir"), ["/work/issue-7"]);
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
/** 内部で、ホストがアドレスを持たない（コンテナからホストに届かない）ネットワーク */
const HOSTLESS = { "com.docker.network.bridge.inhibit_ipv4": "true" };
const internal = [{ Internal: true, Options: HOSTLESS }];

test("作ったコンテナの検査: 隔離どおりなら問題なし。内部でないネットワーク、ホストがアドレスを持つネットワーク、ホストのパスのマウント、特権・権限・root、決めていない環境変数は、それぞれ挙げる", () => {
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
  assert.deepEqual(inspectProblems([isolated()], [{ Internal: false, Options: HOSTLESS }], image, expected), [
    `ネットワーク ${names.network} が内部（外へ出られない）でない`,
  ]);
  for (const options of [{}, { "com.docker.network.bridge.inhibit_ipv4": "false" }, undefined]) {
    assert.deepEqual(
      inspectProblems([isolated()], [{ Internal: true, Options: options }], image, expected),
      [`ネットワーク ${names.network} でホストがアドレスを持つ（コンテナからホストに届く）`],
      JSON.stringify(options),
    );
  }
  assert.deepEqual(networkProblems(internal, names), [], "ネットワークだけの検査（作り直すかを決める）も同じ");
  assert.equal(networkProblems([{ Internal: true }], names).length, 1);
  assert.ok(inspectProblems(null, null, null, expected).length >= 5, "読めない検査の結果は隔離とみなさない");
  const withTerm = isolated();
  withTerm.Config.Env.push("TERM=xterm", "HOSTNAME=x");
  assert.deepEqual(inspectProblems([withTerm], internal, image, expected), [], "端末と名前の環境変数は Docker が足す");
});

test("確かめに渡すもの: ダミーの値、ホストとコンテナのホームの個人設定、deny の秘密の場所（glob の無いもの）を読めないこと、書けない・書ける場所、プロキシを通さずにつながらない・外の名前を引けないこと、断る・通す宛先", () => {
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
    "/work/issue-7/.dev.vars",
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
  assert.deepEqual(
    spec.unresolvable,
    ["api.cloudflare.com", "github.com"],
    "外の名前は、断る宛先も通す宛先も中では引けない",
  );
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
  assert.ok(agentPrompt(7).includes("依存の追加・更新は人の承認が要るので行わず"), "確認なしでは承認を求められない");
});

test("Docker の接続先は、手元のソケット（unix・npipe）だけを隔離に使う（リモートの Docker には作業ツリーとログインを置かない）", () => {
  for (const endpoint of [
    "unix:///var/run/docker.sock",
    "unix:///Users/u/.colima/default/docker.sock",
    "npipe:////./pipe/docker_engine",
  ])
    assert.ok(localEndpoint(endpoint), endpoint);
  for (const endpoint of ["tcp://10.0.0.5:2375", "ssh://u@build-host", "https://docker.example", "", "unix"])
    assert.ok(!localEndpoint(endpoint), endpoint);
});

test("ネットワークは、内部で、ホストにアドレスを付けずに作る（コンテナからホストのサービスに届かないように）", () => {
  assert.deepEqual(networkCreateArgs(names), [
    "network",
    "create",
    "--internal",
    "-o",
    "com.docker.network.bridge.inhibit_ipv4=true",
    "kit-sandbox-member-auth-7",
  ]);
});

test("依存のファイル（kit.config.json の dependencyFiles）の変更は、パスが同じものだけを挙げる", () => {
  assert.deepEqual(
    dependencyChanges(
      ["kit/gate.ts", "package.json", "sub/package.json", "package-lock.json"],
      ["package.json", "package-lock.json"],
    ),
    ["package.json", "package-lock.json"],
  );
  assert.deepEqual(dependencyChanges(["kit/gate.ts"], ["package.json"]), []);
});

test("git のフックの変更は、有効なフックの場所（作業ツリーからの相対パス）の下のものだけを挙げ、作業ツリーの外なら挙げない", () => {
  const changed = [".githooks/post-merge", ".githooks/pre-push", ".githooks.md", "docs/.githooks/x", "kit/gate.ts"];
  assert.deepEqual(hookChanges(changed, ".githooks"), [".githooks/post-merge", ".githooks/pre-push"]);
  assert.deepEqual(hookChanges(["tools/hooks/pre-commit"], "tools/hooks"), ["tools/hooks/pre-commit"]);
  assert.deepEqual(
    hookChanges(["post-merge", "kit/gate.ts"], ""),
    ["post-merge"],
    "作業ツリーの直下がフックの場所のとき",
  );
  for (const outside of ["..", "../hooks"])
    assert.deepEqual(hookChanges(changed, outside), [], `作業ツリーの外（${outside}）はコミットで変えられない`);
});

test("プロジェクトの名前は origin（資格情報を除いた URL）で決め、名前が同じ別のリポジトリと分ける（Issue の番号はリポジトリごと）", () => {
  const a = projectName("https://github.com/org-a/member-auth.git");
  assert.match(a, /^member-auth-[0-9a-f]{8}$/);
  assert.notEqual(
    projectName("https://github.com/org-b/member-auth.git"),
    a,
    "ログイン・会話・作業ツリーを取り違えない",
  );
  assert.equal(projectName("https://github.com/org-a/member-auth.git"), a, "同じリポジトリの別の複製・worktree は同じ");
  assert.match(projectName("git@github.com:o/r.git"), /^r-[0-9a-f]{8}$/);
  assert.match(projectName("https://github.com/o/r/"), /^r-[0-9a-f]{8}$/);
  assert.equal(sandboxNames(a, 7).agent, `kit-sandbox-${a}-7`);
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
  /** docker context inspect の接続先 */
  endpoint?: string;
  /** すでにあるネットワーク（名前から docker network inspect の中身） */
  networks?: Record<string, unknown>;
  /** network create の --internal・ホストのアドレスの指定が効かない（古い Docker など） */
  ignoreInternal?: boolean;
  ignoreHostless?: boolean;
  stopFails?: boolean;
  volumeInUse?: boolean;
  extraMount?: Record<string, string>;
  probeExit?: number;
  loggedIn?: boolean;
  volumes?: string[];
  running?: string[];
  bundle?: string;
  /** fetch で、中の作業ツリーの代わりにする git リポジトリ（渡されたシェルの文をここで動かす） */
  container?: string;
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
const networks = fs.existsSync(file("networks")) ? JSON.parse(fs.readFileSync(file("networks"), "utf8")) : scenario.networks || {};
const saveNetworks = (map) => fs.writeFileSync(file("networks"), JSON.stringify(map));
const HOSTLESS = "com.docker.network.bridge.inhibit_ipv4";
let stdin = "";
if (args[0] === "start" && args.includes("-i")) stdin = fs.readFileSync(0).toString("utf8");
fs.appendFileSync(state + "/calls.jsonl", JSON.stringify({ args, stdin, env: Object.keys(process.env) }) + "\\n");
const out = (value) => process.stdout.write(typeof value === "string" ? value : JSON.stringify(value));
const [cmd, sub] = args;
if (cmd === "version") process.exit(scenario.daemonDown ? 1 : 0);
if (cmd === "image") { out([{ Config: { Env: ["PATH=/usr/local/bin:/usr/bin", "NODE_VERSION=26"] } }]); process.exit(0); }
if (cmd === "build") process.exit(0);
if (cmd === "context") { out(scenario.endpoint || process.env.DOCKER_HOST || "unix:///var/run/docker.sock"); process.exit(0); }
if (cmd === "network" && sub === "inspect") { if (!networks[args[2]]) process.exit(1); out([networks[args[2]]]); process.exit(0); }
if (cmd === "network" && sub === "create") {
  // ignoreOptions: 古い Docker などで、付けた指定が効かない
  const options = {};
  if (args.includes("-o") && !scenario.ignoreHostless) options[args[args.indexOf("-o") + 1].split("=")[0]] = args[args.indexOf("-o") + 1].split("=")[1];
  networks[args.at(-1)] = { Internal: args.includes("--internal") && !scenario.ignoreInternal, Options: options };
  saveNetworks(networks);
  process.exit(0);
}
if (cmd === "network" && sub === "rm") { if (!networks[args[2]]) process.exit(1); delete networks[args[2]]; saveNetworks(networks); process.exit(0); }
if (cmd === "network") process.exit(0);
if (cmd === "volume" && sub === "inspect") process.exit(volumes.includes(args[2]) ? 0 : 1);
if (cmd === "volume" && sub === "create") { saveVolumes([...volumes, args[2]]); process.exit(0); }
if (cmd === "volume" && sub === "rm") {
  if (scenario.volumeInUse) { process.stderr.write("volume is in use"); process.exit(1); }
  saveVolumes(volumes.filter((v) => v !== args.at(-1)));
  process.exit(0);
}
if (cmd === "stop" && scenario.stopFails) { process.stderr.write("cannot connect to the Docker daemon"); process.exit(1); }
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
  if (name.endsWith("-fetch") && scenario.container) {
    // 中の作業ツリーの代わりの git リポジトリで、渡されたシェルの文をそのまま動かす（/tmp はコンテナごとの場所に置き換える）
    const r = require("node:child_process").spawnSync("/bin/sh", ["-c", command[2].replaceAll("/tmp/", state + "/")], { cwd: scenario.container, env: { ...process.env, PATH: process.env.PATH + ":/usr/bin:/bin" } });
    process.stdout.write(r.stdout);
    process.exit(r.status);
  }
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
    git("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main");
    git("remote", "add", "origin", `https://x-access-token:${DUMMY}@github.com/o/r.git`);
    git("switch", "-q", "-c", "chore/7-x");
    writeFileSync(join(bin, "docker"), `#!${execPath}\n${FAKE_DOCKER}`);
    writeFileSync(
      join(bin, "gh"),
      `#!/bin/sh\nif [ "$1" = repo ]; then echo main; exit; fi\necho '{"title":"題","body":"本文","comments":[]}'\n`,
    );
    chmodSync(join(bin, "docker"), 0o755);
    chmodSync(join(bin, "gh"), 0o755);
    const gitPath = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
    symlinkSync(gitPath, join(bin, "git"));
    await fn({ repo, home, bin, state, base });
  });

/** kit/sandbox.mjs を、偽のホームと PATH（偽の docker・gh と git だけ）と、ダミーの秘密を入れた環境変数で動かす */
const sandbox = (
  p: Place,
  args: string[],
  scenario: Scenario = {},
  extraEnv: Record<string, string> = {},
  cwd = p.repo,
) =>
  spawnSync(execPath, [SANDBOX, ...args], {
    cwd,
    encoding: "utf8",
    env: {
      HOME: p.home,
      PATH: p.bin,
      TMPDIR: env["TMPDIR"] ?? tmpdir(),
      FAKE_DOCKER_STATE: p.state,
      FAKE_DOCKER_SCENARIO: JSON.stringify(scenario),
      GH_TOKEN: DUMMY,
      CLOUDFLARE_API_TOKEN: DUMMY,
      ANTHROPIC_API_KEY: DUMMY,
      ...extraEnv,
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
/** テストの origin（資格情報を除いたもの）から決まるプロジェクトと、その Issue #7 の名前 */
const PROJECT = projectName("https://github.com/o/r.git");
const N = sandboxNames(PROJECT, 7);
const work = N.work;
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
        mounts.every((m) => m.startsWith(`type=volume,src=kit-sandbox-${PROJECT}-`)),
        mounts.join(" "),
      );
      const envs = create.args.flatMap((a, i) => (a === "--env" ? [(create.args[i + 1] ?? "").split("=")[0]] : []));
      for (const key of ["GH_TOKEN", "CLOUDFLARE_API_TOKEN", "ANTHROPIC_API_KEY", "HOME", "PATH"]) {
        assert.ok(!envs.includes(key), `${key} をコンテナに渡さない`);
      }
    }
    const order = creates.map(
      (c) => c.args[c.args.indexOf("--name") + 1]?.replace(new RegExp(`^${N.agent}-?`), "") || "agent",
    );
    assert.deepEqual(order, ["probe", "status", "clone", "issue", "install", "agent"], "確かめとログインの確認が先");
    const probeArg = creates[0]?.args.at(-1) ?? "";
    for (const path of [join(p.home, ".config/app"), join(p.home, ".claude"), "/work/issue-7/.dev.vars"]) {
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

test("隔離不能時の停止: Docker が無い・動かない・手元でない、ネットワークが内部でない・ホストに届く、ホストのパスをマウントした、確かめが NG、ログインが無い、のどれでも、エージェントを動かさずに 1 で終える", async () => {
  const cases: [string, Scenario, string, boolean?][] = [
    ["Docker が無い", {}, "Docker が使えないので、隔離環境を作れません", true],
    ["Docker が動かない", { daemonDown: true }, "Docker が使えないので、隔離環境を作れません"],
    ["内部にできない", { ignoreInternal: true }, "が内部（外へ出られない）でない"],
    ["ホストにアドレスが付く", { ignoreHostless: true }, "でホストがアドレスを持つ（コンテナからホストに届く）"],
    ["リモートの Docker", { endpoint: "ssh://u@build-host" }, "手元の Docker ではありません（ssh://u@build-host）"],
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
      assert.ok(!calls(p).some((c) => c.args[0] === "start" && c.args.at(-1) === `${N.agent}`), what);
      assert.deepEqual(volumesOf(p), [], `${what}: 作った作業ツリーは消す（直してから、そのまま start し直せる）`);
    });
  }
  await withPlace((p) => {
    const r = sandbox(p, ["resume", "7"], { volumes: [work], probeExit: 1 });
    assert.equal(r.status, 1, r.stderr);
    assert.equal(agentRan(p), null, "続きを動かすときも、確かめが NG なら止まる");
  });
  await withPlace((p) => {
    const r = sandbox(p, ["start", "7"], {}, { DOCKER_HOST: "tcp://10.0.0.5:2375" });
    assert.equal(r.status, 1, r.stderr);
    assert.match(
      r.stderr,
      /手元の Docker ではありません（tcp:\/\/10\.0\.0\.5:2375）/,
      "DOCKER_HOST の接続先も、Docker が使う接続先として判定する",
    );
    // 環境変数の優先を自分で決めず、Docker が使うと答えた接続先で判定する（DOCKER_HOST が手元でも、Docker がリモートと答えれば止まる）
    const remote = sandbox(
      p,
      ["start", "7"],
      { endpoint: "ssh://u@build-host" },
      { DOCKER_HOST: "unix:///var/run/docker.sock" },
    );
    assert.equal(remote.status, 1, remote.stderr);
    assert.match(remote.stderr, /手元の Docker ではありません（ssh:\/\/u@build-host）/);
    assert.ok(
      !calls(p).some((c) => ["build", "create", "volume", "network"].includes(c.args[0] ?? "")),
      "何も作らない",
    );
  });
});

test("前に作ったネットワークがホストにアドレスを持つ（古い作り方）なら、プロキシと一緒に作り直す", async () => {
  await withPlace((p) => {
    const old = { Internal: true, Options: {} };
    const r = sandbox(p, ["start", "7"], { networks: { [N.network]: old } });
    assert.equal(r.status, 0, r.stderr);
    const done = calls(p).map((c) => c.args.join(" "));
    const removed = done.indexOf(`network rm ${N.agent}`);
    assert.ok(removed > done.indexOf(`rm -f ${N.agent}-proxy`), "プロキシを外してから消す");
    assert.equal(
      done[removed + 1],
      `network create --internal -o com.docker.network.bridge.inhibit_ipv4=true ${N.agent}`,
    );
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
    const running = sandbox(p, ["start", "7"], { running: [`${N.agent}`] });
    assert.match(running.stderr, /コンテナが残っています/);
    assert.deepEqual(volumesOf(p), [], "残ったコンテナがあれば、作業ツリーを作る前に止まる");
    assert.equal(agentRan(p), null);
  });
});

test("停止・再開: stop は動いているエージェントだけを止め、resume は作業ツリーがあるときだけ、確かめてから続きの指示で動かす", async () => {
  await withPlace((p) => {
    const failed = sandbox(p, ["stop", "7"], { running: [`${N.agent}`], stopFails: true });
    assert.equal(failed.status, 1, "止められなければ 1 で終える");
    assert.match(failed.stderr, /止められませんでした（cannot connect to the Docker daemon）/);
    assert.ok(!failed.stdout.includes("止めました"));
    assert.match(sandbox(p, ["stop", "7"]).stderr, /コンテナはありません/);
    const stopped = sandbox(p, ["stop", "7"], { running: [`${N.agent}`] });
    assert.equal(stopped.status, 0, stopped.stderr);
    assert.ok(calls(p).some((c) => c.args.join(" ") === `stop --time 30 ${N.agent}`));
    assert.match(sandbox(p, ["resume", "7"]).stderr, /作業ツリーがありません/);
    const resumed = sandbox(p, ["resume", "7"], { volumes: [work] });
    assert.equal(resumed.status, 0, resumed.stderr);
    const ran = agentRan(p) ?? "";
    assert.ok(ran.startsWith('["agent-cli","resume","中断したところから'), ran);
    const names = calls(p)
      .filter((c) => c.args[0] === "create")
      .map((c) => c.args[c.args.indexOf("--name") + 1]);
    assert.deepEqual(names, [`${N.agent}-probe`, `${N.agent}-status`, `${N.agent}`]);
  });
});

test("Issue をまたいで止める・再開しても、エージェントは Issue ごとの作業の場所で動く（続ける会話を、ほかの Issue のものと取り違えない）", async () => {
  await withPlace((p) => {
    const work8 = sandboxNames(PROJECT, 8).work;
    for (const issue of ["7", "8", "7"]) {
      assert.equal(sandbox(p, ["resume", issue], { volumes: [work, work8] }).status, 0);
    }
    const workdirs = calls(p)
      .filter(
        (c) =>
          c.args[0] === "create" &&
          new RegExp(`^kit-sandbox-${PROJECT}-\\d+$`).test(c.args[c.args.indexOf("--name") + 1] ?? ""),
      )
      .map((c) => c.args[c.args.indexOf("--workdir") + 1]);
    assert.deepEqual(workdirs, ["/work/issue-7", "/work/issue-8", "/work/issue-7"]);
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
    assert.match(
      create.at(-4) ?? "",
      new RegExp(`^kit-sandbox-${PROJECT}:[0-9a-f]{12}$`),
      "このプロジェクトのイメージで動かす",
    );
    assert.ok(create.includes("--read-only") && create.includes("--network"), "同じ隔離で動かす");
    const order = calls(p)
      .filter((c) => c.args[0] === "create")
      .map((c) => c.args[c.args.indexOf("--name") + 1]);
    assert.deepEqual(order, [`${N.agent}-probe`, `${N.agent}-run`], "確かめてから動かす");
    const ng = sandbox(p, ["run", "7", "--", "npm", "run", "check"], { volumes: [work], probeExit: 1 });
    assert.equal(ng.status, 1);
    assert.equal(
      calls(p).filter((c) => c.args[0] === "start" && c.args.at(-1) === `${N.agent}-run`).length,
      1,
      "確かめが NG なら動かさない",
    );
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
      assert.match(r.stdout, /取り込み（git merge）は人が行います/, "AI エージェントは取り込まない");
      assert.match(r.stdout, /git merge --ff-only refs\/sandbox\/7/, "人に取り込み方を出す");
      assert.ok(
        r.stdout.includes("git diff --no-relative HEAD...refs/sandbox/7"),
        "読む差分のコマンドも、diff.relative の設定やサブディレクトリに依らずリポジトリ全体を出す",
      );
      assert.ok(!r.stdout.includes("特に読むファイル"), "依存のファイルとフックが変わらなければ挙げない");
      assert.ok(r.stdout.includes("報告[2Jです") && !r.stdout.includes("\u001b"), r.stdout);
    });
    assert.match(sandbox(p, ["fetch", "7"], { volumes: [work] }).stderr, /新しいコミットがありません/);
  });
});

test("fetch は、origin/HEAD を渡す前の start で作った作業ツリー（origin/main だけがある）からも、中のコミットを受け取る", async () => {
  for (const legacy of [true, false]) {
    await withPlace(async (p) => {
      await withTemp((dir) => {
        const inner = join(dir, "inner");
        mkdirSync(inner);
        const git = (...args: string[]) => execFileSync("git", args, { cwd: inner, encoding: "utf8" });
        git("init", "-q");
        // 以前の start は、ブランチと origin/main だけを取り込んでいた
        git(
          "fetch",
          "-q",
          p.repo,
          "refs/heads/chore/7-x:refs/heads/chore/7-x",
          "refs/remotes/origin/main:refs/remotes/origin/main",
        );
        if (!legacy) git("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main");
        git("checkout", "-q", "chore/7-x");
        writeFileSync(join(inner, "work.txt"), "中の作業\n");
        git("add", ".");
        git("-c", "user.name=a", "-c", "user.email=a@example.invalid", "commit", "-q", "-m", "中の変更");
        const r = sandbox(p, ["fetch", "7"], { volumes: [work], container: inner });
        assert.equal(r.status, 0, `${legacy ? "以前" : "今"}の作業ツリー: ${r.stderr}`);
        assert.equal(
          execFileSync("git", ["rev-parse", "refs/sandbox/7"], { cwd: p.repo, encoding: "utf8" }),
          git("rev-parse", "HEAD"),
        );
        assert.match(r.stdout, /中の変更/);
      });
    });
  }
});

test("fetch は、依存のファイル（dependencyFiles。名前を変えて別のファイルにしたときも）と git のフックの変更を、人が特に読むファイルとして挙げる（git の diff.relative の設定と、サブディレクトリからの実行に依らない）", async () => {
  /** 中のエージェントの変更（change）を clone でコミットし、bundle にして fetch する（cwd から） */
  const fetchChange = (
    p: Place,
    dir: string,
    change: (clone: string, git: (...args: string[]) => string) => void,
    cwd = p.repo,
  ) => {
    const clone = join(dir, "clone");
    execFileSync("git", ["clone", "-q", "-b", "chore/7-x", p.repo, clone]);
    const git = (...args: string[]) => execFileSync("git", args, { cwd: clone, encoding: "utf8" });
    change(clone, git);
    writeFileSync(join(clone, "src.ts"), "export {};\n");
    git("add", "-A");
    git("-c", "user.name=a", "-c", "user.email=a@example.invalid", "commit", "-q", "-m", "依存を変えた");
    const bundle = join(dir, "out.bundle");
    git("bundle", "create", "-q", bundle, `${p.base}..HEAD`);
    const head = execFileSync("git", ["rev-parse", "HEAD"], { cwd: p.repo, encoding: "utf8" });
    const r = sandbox(p, ["fetch", "7"], { volumes: [work], bundle, report: "報告\n" }, {}, cwd);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /取り込み（git merge）は人が行います/);
    assert.equal(execFileSync("git", ["rev-parse", "HEAD"], { cwd: p.repo, encoding: "utf8" }), head);
    assert.equal(
      execFileSync("git", ["rev-parse", "refs/sandbox/7"], { cwd: p.repo, encoding: "utf8" }),
      git("rev-parse", "HEAD"),
    );
    return r.stdout;
  };
  const dependency = (clone: string) =>
    writeFileSync(join(clone, "package.json"), '{"dependencies":{"left-pad":"1.3.0"}}\n');
  await withPlace(async (p) => {
    await withTemp((dir) => {
      assert.match(fetchChange(p, dir, dependency), /依存のファイル（人の承認が要る）: package\.json/);
    });
  });
  await withPlace(async (p) => {
    // 人の git の設定で diff.relative が有効でも、サブディレクトリから実行しても、リポジトリ全体の変更を挙げる
    execFileSync("git", ["config", "diff.relative", "true"], { cwd: p.repo });
    mkdirSync(join(p.repo, "sub"));
    await withTemp((dir) => {
      assert.match(
        fetchChange(p, dir, dependency, join(p.repo, "sub")),
        /依存のファイル（人の承認が要る）: package\.json/,
      );
    });
  });
  await withPlace(async (p) => {
    const lock = `{"lockfileVersion":3,"packages":{"":{"name":"x"},"node_modules/left-pad":{"version":"1.3.0"}}}\n`;
    writeFileSync(join(p.repo, "package-lock.json"), lock);
    execFileSync("git", ["add", "package-lock.json"], { cwd: p.repo });
    execFileSync("git", ["commit", "-q", "-m", "ホストの依存のファイル"], { cwd: p.repo });
    await withTemp((dir) => {
      // npm は npm-shrinkwrap.json を package-lock.json より先に使う。git は名前の変更として扱い、一覧には新しい名前だけを出す
      const out = fetchChange(p, dir, (_clone, git) => git("mv", "package-lock.json", "npm-shrinkwrap.json"));
      assert.match(out, /依存のファイル（人の承認が要る）: package-lock\.json/);
    });
  });
  await withPlace(async (p) => {
    // ホストは、作業ツリーの中のフックを使う（このリポジトリの .githooks と同じ）
    execFileSync("git", ["config", "core.hooksPath", ".githooks"], { cwd: p.repo });
    await withTemp((dir) => {
      const out = fetchChange(p, dir, (clone) => {
        mkdirSync(join(clone, ".githooks"));
        writeFileSync(join(clone, ".githooks", "post-merge"), "#!/bin/sh\necho 取り込みで動く\n", { mode: 0o755 });
      });
      assert.match(out, /git のフック（取り込みや push の時点で動く）: \.githooks\/post-merge/);
    });
  });
});

test("clean は、その Issue のコンテナ・プロキシ・ネットワーク・作業ツリーを消し、ログインのホームは残す。消せなければ 1 で終える", async () => {
  await withPlace((p) => {
    const network = { [N.network]: { Internal: true, Options: HOSTLESS } };
    const busy = sandbox(p, ["clean", "7"], { volumes: [work], networks: network, volumeInUse: true });
    assert.equal(busy.status, 1, "使われているボリュームは消せない（run の検査の途中など）");
    assert.match(busy.stderr, new RegExp(`消せませんでした: ${work}（volume is in use）`));
    assert.ok(!busy.stdout.includes("消しました"));
    assert.equal(sandbox(p, ["clean", "7"]).status, 0, "何も無ければ、消すものが無いだけ");
    assert.equal(sandbox(p, ["clean", "7"], { volumes: [work], networks: network }).status, 0);
    const done = calls(p).map((c) => c.args.join(" "));
    for (const expectedCall of [
      `rm -f ${N.agent}`,
      `rm -f ${N.agent}-proxy`,
      `network rm ${N.agent}`,
      `volume rm ${work}`,
    ]) {
      assert.ok(done.includes(expectedCall), expectedCall);
    }
    assert.ok(!done.some((c) => c.includes(N.home)), "ログインは残す");
  });
});

test("origin が無ければ、何も作らずに止まる（隔離環境の名前を、origin のリポジトリごとに分けるため）", async () => {
  await withPlace((p) => {
    execFileSync("git", ["remote", "remove", "origin"], { cwd: p.repo });
    for (const args of [["login"], ["start", "7"], ["clean", "7"]]) {
      const r = sandbox(p, args);
      assert.equal(r.status, 1, args.join(" "));
      assert.match(r.stderr, /origin がありません/);
    }
    assert.ok(
      !calls(p).some((c) => ["build", "create", "volume", "network", "rm"].includes(c.args[0] ?? "")),
      "何も作らず消さない",
    );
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

test("隔離環境は GitHub と origin/HEAD が違えば停止し、一致すれば master を bundle で渡す", async () => {
  await withPlace((p) => {
    const git = (...args: string[]) => execFileSync("git", args, { cwd: p.repo });
    git("update-ref", "refs/remotes/origin/master", p.base);
    const gh = join(p.bin, "gh");
    writeFileSync(gh, readFileSync(gh, "utf8").replace("echo main", "echo master"));
    const conflict = sandbox(p, ["start", "7"]);
    assert.notEqual(conflict.status, 0);
    assert.match(conflict.stderr, /一致しません/);
    git("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/master");
    const started = sandbox(p, ["start", "7"]);
    assert.equal(started.status, 0, started.stderr);
    const clone = calls(p).find((c) => c.args[0] === "start" && c.args.at(-1)?.endsWith("-clone"));
    assert.ok(clone?.stdin.includes("refs/remotes/origin/master"));
    assert.ok(!clone?.stdin.includes("refs/remotes/origin/main"));
    assert.ok(
      calls(p).some((c) =>
        c.args.join(" ").includes("git symbolic-ref refs/remotes/origin/HEAD refs/remotes/origin/master"),
      ),
    );
    // 中の既定ブランチの照合（kit/default-branch.mjs）は github.com に届かないので、取得時に照合した既定も渡す
    assert.ok(
      calls(p).some((c) => c.args.join(" ").includes("git symbolic-ref refs/kit/checkout refs/remotes/origin/master")),
    );
  });
});

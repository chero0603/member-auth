import { githubBranch } from "./default-branch.mjs";
// 無人実行の隔離環境（#310）。AI エージェントを Docker のコンテナの中で確認なしに動かし、Issue を PR の作成の前まで進めさせる。
// 同じユーザーのままでは、エージェントとその子プロセスがホストの秘密（~/.ssh、資格情報、秘密の値のファイル）と本番の権限に
// 届くので、コンテナには次だけを渡す（人が決めた方式。#310 のコメント。判定は kit/sandbox.ts）:
// - ファイル: ホストのパスは何もマウントしない。作業ツリーは今のブランチを git bundle にしてコンテナ専用のボリュームに複製し、
//   エージェントのホーム（ログイン）は別のボリュームに置く。成果のコミットは fetch で bundle にして別の ref に受け取る
// - Docker: 手元の Docker だけを使う（リモートの Docker には作業ツリーとログインを置かない）
// - 出力: コンテナからの出力は、端末を操る制御文字を除いてから出す（人が操作するログインを除く）
// - 環境変数: プロキシの指定と kit.config.json の sandbox.agent.env だけ。GitHub と本番の資格情報は渡さない
// - 通信: 外へ出られず、ホストもアドレスを持たない内部ネットワークに置き、許可リスト（sandbox.allow）だけを通すプロキシ
//   （kit/sandbox/proxy.mjs）を通す
// - 権限: root にならず、権限をすべて外し、ルートのファイルシステムは読み取りだけ
// コンテナは作るたびに docker inspect で隔離を確かめ、エージェントやコマンドの前には、同じ隔離で確かめ（kit/sandbox/probe.mjs）を
// 動かす。満たさなければ動かさずに止まる（隔離できないときに、ホストで代わりに動かすことはしない）。
// 使い方（作業ツリーで）:
//   node kit/sandbox.mjs login                    … 人が別の端末で 1 回だけ打つ。コンテナの中でエージェントにログインする
//   node kit/sandbox.mjs start <番号>             … 今のブランチ（<種類>/<番号>-…）を複製し、エージェントに Issue を進めさせる
//   node kit/sandbox.mjs stop <番号>              … 止める（作業ツリーとエージェントの会話は残る）
//   node kit/sandbox.mjs resume <番号>            … 止めたところから続けさせる
//   node kit/sandbox.mjs run <番号> -- <コマンド>…  … 同じ隔離で、作業ツリーでコマンドを動かす（検査など）
//   node kit/sandbox.mjs fetch <番号>             … コンテナのコミットを refs/sandbox/<番号> に受け取り、差分とエージェントの報告を出す
//                                                   （作業ツリーは変えない。取り込みは、人が差分を読んでから行う）
//   node kit/sandbox.mjs clean <番号>             … その Issue のコンテナ・ネットワーク・作業ツリーを消す（ログインとイメージは残す）
import { spawn, spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig } from "./load-config.mjs";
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
  PROXY_PORT,
  printable,
  privatePatterns,
  probeSpec,
  projectName,
  publicRemote,
  resumePrompt,
  sandboxNames,
  WORK,
} from "./sandbox.ts";

const USAGE =
  "使い方: node kit/sandbox.mjs login | <start|stop|resume|fetch|clean> <Issue 番号> | run <Issue 番号> -- <コマンド>…";

/** message を出して止まる */
const fail = (message) => {
  console.error(message);
  process.exit(1);
};
const run = (command, args, options = {}) => spawnSync(command, args, { encoding: "utf8", ...options });
const ok = (result) => result.status === 0;
const parse = (result) => {
  try {
    return JSON.parse(result.stdout);
  } catch {
    return null;
  }
};

// ---------- 引数 ----------

const [action, rawIssue, ...rest] = process.argv.slice(2);
const actions = ["start", "stop", "resume", "run", "fetch", "clean"];
const valid = action === "login" ? rawIssue === undefined : actions.includes(action) && /^\d+$/.test(rawIssue ?? "");
if (!valid) fail(USAGE);
const issue = action === "login" ? null : Number(rawIssue);
const command = rest[0] === "--" ? rest.slice(1) : rest;
if ((action === "run") !== command.length > 0) fail(USAGE);

// ---------- 隔離を作れるか ----------

const docker = (...args) => run("docker", args);
const server = docker("version", "--format", "{{.Server.Version}}");
if (server.error || !ok(server)) {
  fail(
    `Docker が使えないので、隔離環境を作れません（${(server.error?.message ?? server.stderr ?? "").trim()}）。` +
      "エージェントは動かしません。ホストで代わりに無人で動かさないでください。",
  );
}
// Docker 自身が使うと答えた接続先で判定する（DOCKER_HOST・DOCKER_CONTEXT・docker context use の優先を、ここで決めない。
// 今の context を名前なしで調べると、DOCKER_HOST があればそれを指す既定の context を返す。29.6.2 で確かめた）
const endpoint = docker("context", "inspect", "--format", "{{.Endpoints.docker.Host}}").stdout.trim();
if (!localEndpoint(endpoint)) {
  fail(
    `Docker の接続先が手元の Docker ではありません（${endpoint}）。作業ツリーとログインをほかのマシンに置かないよう、` +
      "手元の Docker（unix ソケット）に切り替えてから実行してください。",
  );
}

const git = (...args) => run("git", args);
const root = git("rev-parse", "--show-toplevel").stdout.trim();
if (!root) fail("git のリポジトリの中で実行してください。");
const config = loadConfig(root);
const sandbox = config.sandbox ?? fail("kit.config.json に sandbox がありません（docs/sandbox.md）。");
// 名前は origin のリポジトリごとに分ける（Issue の番号はリポジトリごと。別の複製・worktree は同じプロジェクトで、ログインを共有する）
const origin = git("remote", "get-url", "origin");
if (!ok(origin))
  fail("origin がありません。隔離環境は origin のリポジトリごとに作ります（git remote add origin <URL>）。");
const remote = publicRemote(origin.stdout.trim());
const project = projectName(remote);
const names = sandboxNames(project, issue ?? "login");
const env = containerEnv(names, sandbox.agent.env ?? {});

const SANDBOX_DIR = fileURLToPath(new URL("./sandbox/", import.meta.url));
const nodeVersion =
  config.nodeVersionFile && existsSync(join(root, config.nodeVersionFile))
    ? readFileSync(join(root, config.nodeVersionFile), "utf8").trim().replace(/^v/, "")
    : process.versions.node.split(".")[0];
const buildArgs = {
  NODE_VERSION: nodeVersion,
  PACKAGES: (sandbox.packages ?? []).join(" "),
  AGENT_INSTALL: sandbox.agent.install,
};
const image = imageTag(
  project,
  createHash("sha256")
    .update(
      [
        ...["Dockerfile", "proxy.mjs", "probe.mjs"].map((file) => readFileSync(join(SANDBOX_DIR, file), "utf8")),
        ...Object.entries(buildArgs).map(([key, value]) => `${key}=${value}`),
      ].join("\0"),
    )
    .digest("hex"),
);

/** 秘密の値の場所（.claude/settings.json の deny の Read・Edit・Write の対象）。確かめで、中から読めないことを示す */
const settingsPath = join(root, ".claude", "settings.json");
const secretPatterns = privatePatterns(
  existsSync(settingsPath) ? JSON.parse(readFileSync(settingsPath, "utf8")) : null,
);

// ---------- コンテナ ----------

function ensureImage() {
  if (ok(docker("image", "inspect", image))) return;
  console.error(`隔離環境のイメージ ${image} を作ります（初回は数分かかります）。`);
  const args = Object.entries(buildArgs).flatMap(([key, value]) => ["--build-arg", `${key}=${value}`]);
  const built = spawnSync("docker", ["build", "-t", image, ...args, SANDBOX_DIR], { stdio: ["ignore", 2, 2] });
  if (!ok(built)) fail("隔離環境のイメージを作れませんでした（上の出力）。");
}

/** 内部ネットワーク（外へ出られない）と、そことホストの外の両方につながるプロキシ。許可リストが変わればプロキシを作り直す */
function ensureNetwork(withProxy = true) {
  const current = docker("network", "inspect", names.network);
  if (ok(current) && networkProblems(parse(current), names).length) {
    // 前の作り方（ホストにアドレスがある）のネットワークは、つないだプロキシを外してから作り直す
    docker("rm", "-f", names.proxy);
    const removed = docker("network", "rm", names.network);
    if (!ok(removed)) {
      fail(
        `ネットワーク ${names.network} を作り直せませんでした（${removed.stderr.trim()}）。動いているコンテナを止めてから（stop）、やり直してください。`,
      );
    }
  }
  if (!ok(current) || networkProblems(parse(current), names).length) {
    const created = docker(...networkCreateArgs(names));
    if (!ok(created)) fail(`内部ネットワークを作れませんでした（${created.stderr.trim()}）。`);
  }
  if (!withProxy) return;
  const allow = sandbox.allow.join(",");
  const proxy = parse(docker("container", "inspect", names.proxy))?.[0];
  if (proxy?.State?.Running && proxy.Config?.Labels?.["kit-sandbox.allow"] === allow) return;
  docker("rm", "-f", names.proxy);
  // プロキシも root にならず、権限を外し、読み取りだけで動かす（ホストのパスはマウントしない）
  const started = run("docker", [
    "run",
    "-d",
    "--name",
    names.proxy,
    "--label",
    `kit-sandbox.allow=${allow}`,
    "--network",
    names.network,
    "--read-only",
    "--cap-drop",
    "ALL",
    "--security-opt",
    "no-new-privileges",
    "--user",
    "node",
    image,
    "node",
    "/opt/kit-sandbox/proxy.mjs",
    String(PROXY_PORT),
    ...sandbox.allow,
  ]);
  const connected = ok(started) && docker("network", "connect", "bridge", names.proxy);
  if (!connected || !ok(connected)) fail(`プロキシを動かせませんでした（${(started.stderr ?? "").trim()}）。`);
}

/**
 * 隔離した 1 つのコンテナで args を動かし、終わるのを待って { status, stdout } を返す（終わったコンテナは消す）。作ったら
 * docker inspect で隔離を確かめ、満たさなければ動かさずに消して止まる。input は標準入力に渡す内容、tty は人が操作するとき
 * （ログイン。端末をそのまま渡す）。output は、標準出力を端末に出す（show）か、文字列（text）・Buffer（bytes。bundle）で受け取るか。
 * 端末に出すものと文字列は、制御文字を除く（中のエージェントが書いた文で、ホストの端末を操らせない）
 */
async function contained(name, args, { work = true, workdir, input, tty = false, output = "show" } = {}) {
  const created = docker(
    "create",
    "--name",
    name,
    ...(input !== undefined || tty ? ["-i"] : []),
    ...(tty ? ["-t"] : []),
    ...isolationArgs(names, env, work, workdir),
    image,
    ...args,
  );
  if (!ok(created)) fail(`コンテナを作れませんでした（${created.stderr.trim()}）。`);
  const problems = inspectProblems(
    parse(docker("container", "inspect", name)),
    parse(docker("network", "inspect", names.network)),
    parse(docker("image", "inspect", image)),
    { names, volumes: [names.home, ...(work ? [names.work] : [])], env: Object.keys(env) },
  );
  if (problems.length) {
    docker("rm", "-f", name);
    fail(`コンテナが隔離されていないので、動かさずに止めました:\n- ${problems.join("\n- ")}`);
  }
  if (tty) {
    const result = spawnSync("docker", ["start", "-a", "-i", name], { stdio: "inherit" });
    docker("rm", "-f", name);
    return { status: result.status ?? 1, stdout: "" };
  }
  const child = spawn("docker", ["start", "-a", ...(input !== undefined ? ["-i"] : []), name], {
    stdio: [input !== undefined ? "pipe" : "ignore", "pipe", "pipe"],
  });
  child.stdin?.end(input);
  const chunks = [];
  if (output === "bytes") child.stdout.on("data", (chunk) => chunks.push(chunk));
  else {
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (t) => (output === "text" ? chunks.push(t) : process.stdout.write(printable(t))));
  }
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (t) => process.stderr.write(printable(t)));
  const status = await new Promise((resolve) => child.on("close", (code) => resolve(code ?? 1)));
  docker("rm", "-f", name);
  return { status, stdout: output === "bytes" ? Buffer.concat(chunks) : printable(chunks.join("")) };
}

/**
 * 同じ隔離で確かめ（kit/sandbox/probe.mjs）を動かす。ホストの環境変数とファイルにダミーの値を置き、中から見えないことも確かめる。
 * 満たさない項目があれば、エージェントを動かさずに止まる
 */
async function probe(work) {
  const dir = mkdtempSync(join(tmpdir(), "kit-sandbox-"));
  const canary = `kit-sandbox-dummy-${randomBytes(12).toString("hex")}`;
  const canaryFile = join(dir, "dummy-secret");
  writeFileSync(canaryFile, `SECRET=${canary}\n`);
  // docker の CLI はこの値を受け継ぐが、コンテナには渡さない（渡せば確かめが NG になる）
  process.env["KIT_SANDBOX_DUMMY_SECRET"] = canary;
  const spec = probeSpec({
    names,
    canary,
    canaryFile,
    hostHome: homedir(),
    privatePatterns: secretPatterns,
    allow: sandbox.allow,
    work,
  });
  const result = await contained(`${names.agent}-probe`, ["node", "/opt/kit-sandbox/probe.mjs", JSON.stringify(spec)], {
    work,
    workdir: work ? WORK : undefined,
    output: "text",
  });
  delete process.env["KIT_SANDBOX_DUMMY_SECRET"];
  rmSync(dir, { recursive: true, force: true });
  console.error(`隔離の確かめ（コンテナの中で、子プロセスからも試した）:\n${result.stdout.trimEnd()}`);
  if (!ok(result)) fail("隔離を確かめられないので、動かさずに止めました（上の NG の項目）。");
}

/** エージェントにログインしているか（コンテナのホームに残したログイン）。していなければ止まる */
async function requireLogin() {
  const status = await contained(`${names.agent}-status`, sandbox.agent.status, { work: false, output: "text" });
  if (!ok(status)) {
    fail(
      "隔離環境のエージェントにログインしていません。人が別の端末で node kit/sandbox.mjs login を実行してから、やり直してください。",
    );
  }
}

const exists = (kind, name) => ok(docker(kind, "inspect", name));

/** 今のブランチがこの Issue のもので、コミットしていない変更が無いこと */
function requireBranch() {
  const branch = git("rev-parse", "--abbrev-ref", "HEAD").stdout.trim();
  if (branchIssue(branch) !== issue)
    fail(`今のブランチ（${branch}）が Issue #${issue} のもの（<種類>/${issue}-…）ではありません。`);
  if (git("status", "--porcelain").stdout.trim())
    fail("コミットしていない変更があります（隔離環境には、コミットしたものだけを写します）。");
  return branch;
}

/** 前のエージェントのコンテナが残っていないこと */
function requireNoAgent() {
  if (exists("container", names.agent)) {
    fail(
      `Issue #${issue} のエージェントのコンテナが残っています（止めて片付けるなら node kit/sandbox.mjs stop ${issue}）。`,
    );
  }
}

/** エージェントを動かす。止めたら（stop）、作業ツリーと会話は残る */
async function runAgent(args) {
  requireNoAgent();
  const result = await contained(names.agent, args);
  console.error(
    `エージェントが終わりました（終了コード ${result.status}）。` +
      `受け取るなら node kit/sandbox.mjs fetch ${issue}、止めたのなら resume ${issue} で続けます。`,
  );
  process.exit(result.status);
}

// ---------- 操作 ----------

if (action === "login") {
  ensureImage();
  ensureNetwork();
  await probe(false);
  const result = await contained(`${names.agent}-run`, sandbox.agent.login, { work: false, tty: true });
  docker("rm", "-f", names.proxy);
  docker("network", "rm", names.network);
  process.exit(result.status);
}

if (action === "stop") {
  if (!exists("container", names.agent)) fail(`Issue #${issue} のエージェントのコンテナはありません。`);
  const stopped = docker("stop", "--time", "30", names.agent);
  const removed = ok(stopped) ? docker("rm", "-f", names.agent) : stopped;
  if (!ok(removed))
    fail(`Issue #${issue} のエージェントを止められませんでした（${printable(removed.stderr).trim()}）。`);
  console.log(`止めました。作業ツリーと会話は残っています。続けるなら node kit/sandbox.mjs resume ${issue}`);
  process.exit(0);
}

if (action === "clean") {
  // 無いものは消さない（消せなかったものだけを挙げる。run の検査の途中なら、ネットワークと作業ツリーは使われていて消せない）
  const removals = [
    ...[names.agent, names.proxy].map((name) => ({ name, args: ["rm", "-f", name] })),
    ...(exists("network", names.network) ? [{ name: names.network, args: ["network", "rm", names.network] }] : []),
    ...(exists("volume", names.work) ? [{ name: names.work, args: ["volume", "rm", names.work] }] : []),
  ];
  const failed = removals.flatMap(({ name, args }) => {
    const result = docker(...args);
    return ok(result) ? [] : [`消せませんでした: ${name}（${printable(result.stderr).trim()}）`];
  });
  if (failed.length)
    fail(`${failed.join("\n")}\n動いているもの（run・エージェント）が終わってから、やり直してください。`);
  console.log(`Issue #${issue} の隔離環境を消しました（ログインとイメージは残しています）。`);
  process.exit(0);
}

if (action === "start") {
  const primary = githubBranch();
  const branch = requireBranch();
  requireNoAgent();
  if (exists("volume", names.work)) {
    fail(
      `Issue #${issue} の作業ツリーがすでにあります。続けるなら resume、作り直すなら clean のあと start してください。`,
    );
  }
  const [name, email] = ["user.name", "user.email"].map((key) => git("config", key).stdout.trim());
  if (!name || !email) fail("git の user.name と user.email を設定してください（コンテナの中のコミットに使います）。");
  if (!ok(git("rev-parse", "--verify", "-q", `refs/remotes/origin/${primary}`)))
    fail(`origin/${primary} がありません（git fetch origin）。`);
  const view = run("gh", ["issue", "view", String(issue), "--json", "title,body,comments"]);
  if (!ok(view)) fail(`Issue #${issue} を読めません（${view.stderr.trim()}）。`);
  const dir = mkdtempSync(join(tmpdir(), "kit-sandbox-"));
  const bundle = join(dir, "repo.bundle");
  const bundled = git("bundle", "create", bundle, branch, `refs/remotes/origin/${primary}`);
  const bytes = ok(bundled) ? readFileSync(bundle) : null;
  rmSync(dir, { recursive: true, force: true });
  if (!bytes) fail(`作業ツリーを bundle にできませんでした（${bundled.stderr.trim()}）。`);

  ensureImage();
  ensureNetwork();
  if (!ok(docker("volume", "create", names.work))) fail("作業ツリーのボリュームを作れませんでした。");
  // エージェントを動かす前に止まったら（隔離の確かめ、ログイン、複製、依存）、作った作業ツリーを消す（直してから、そのまま
  // start し直せるように）。fail はどこからでも process.exit するので、終わるときに見る
  let handedOver = false;
  process.on("exit", () => {
    if (!handedOver) docker("volume", "rm", names.work);
  });
  await probe(true);
  await requireLogin();
  const clone = [
    "set -e",
    `cat > /tmp/repo.bundle`,
    `git init -q ${names.repo} && cd ${names.repo}`,
    `git fetch -q /tmp/repo.bundle "refs/heads/$1:refs/heads/$1" "refs/remotes/origin/${primary}:refs/remotes/origin/${primary}"`,
    `git symbolic-ref refs/remotes/origin/HEAD refs/remotes/origin/${primary}`,
    `git symbolic-ref refs/kit/checkout refs/remotes/origin/${primary}`,
    'git checkout -q "$1" && git remote add origin "$2" && git config user.name "$3" && git config user.email "$4"',
  ].join("\n");
  const steps = [
    ["clone", ["sh", "-c", clone, "_", branch, remote, name, email], bytes],
    ["issue", ["sh", "-c", `cat > ${WORK}/issue.md`], issueText(issue, parse(view))],
  ];
  for (const [step, args, input] of steps) {
    if (!ok(await contained(`${names.agent}-${step}`, args, { workdir: WORK, input })))
      fail(`作業ツリーを用意できませんでした（${step}）。`);
  }
  if (!ok(await contained(`${names.agent}-install`, ["node", "kit/run.mjs", "ciInstall"]))) {
    fail("隔離環境で依存を入れられませんでした（上の出力。許可リストの通信先が足りないかもしれません）。");
  }
  handedOver = true;
  await runAgent([...sandbox.agent.run, agentPrompt(issue)]);
}

// ここから先は、作業ツリーがあるときだけ
if (!exists("volume", names.work))
  fail(`Issue #${issue} の作業ツリーがありません（node kit/sandbox.mjs start ${issue}）。`);
ensureImage();

if (action === "resume") {
  ensureNetwork();
  await probe(true);
  await requireLogin();
  await runAgent([...sandbox.agent.resume, resumePrompt(issue)]);
}

if (action === "run") {
  ensureNetwork();
  await probe(true);
  process.exit((await contained(`${names.agent}-run`, command)).status);
}

// fetch: コンテナのコミット（origin/<既定> から先）を bundle にして受け取り、refs/sandbox/<番号> に置く。作業ツリーは変えない
// （中のエージェントが書いたフック・エージェントのフック・スクリプトを、人が読む前にホストの権限で動かさないため）。取り込みは
// 人が差分を読んでから行う（2026-12-20 に人が決定、#310）。依存のファイル（依存の追加・更新は人の承認が要るが、中のエージェントは
// 確認なしで動くので承認を求められない）と git のフック（取り込みや push の時点で動く）の変更は、特に読むファイルとして挙げる
// origin/HEAD を渡す前の start で作った作業ツリーには origin/HEAD が無く、origin/main だけを渡していた（#328）
ensureNetwork(false);
const exported = await contained(
  `${names.agent}-fetch`,
  [
    "sh",
    "-c",
    'base=$(git symbolic-ref -q refs/remotes/origin/HEAD || echo refs/remotes/origin/main); git bundle create /tmp/out.bundle "$base..HEAD" >/dev/null 2>&1 || exit 3; cat /tmp/out.bundle',
  ],
  { output: "bytes" },
);
if (exported.status === 3) fail("受け取る新しいコミットがありません。");
if (!ok(exported)) fail("コンテナのコミットを bundle にできませんでした。");
const dir = mkdtempSync(join(tmpdir(), "kit-sandbox-"));
const file = join(dir, "out.bundle");
writeFileSync(file, exported.stdout);
const ref = `refs/sandbox/${issue}`;
// 信頼しない bundle なので、受け取るオブジェクトの形を確かめる
const fetched = git("-c", "fetch.fsckObjects=true", "fetch", "-q", file, `+HEAD:${ref}`);
rmSync(dir, { recursive: true, force: true });
if (!ok(fetched)) fail(`受け取れませんでした（bundle を読めない）。${printable(fetched.stderr ?? "").trim()}`);
// 取り込む分（今のブランチから先）だけを出す
const shown = [
  git("log", "--oneline", `HEAD..${ref}`).stdout,
  git("diff", "--no-relative", "--stat", `HEAD...${ref}`).stdout,
];
console.log(printable(`${ref} に受け取りました（作業ツリーは変えていません）:\n${shown.join("\n").trimEnd()}`));
const report = await contained(`${names.agent}-report`, ["cat", `${WORK}/report.md`], {
  workdir: WORK,
  output: "text",
});
console.log(
  ok(report) ? `\nエージェントの報告（${WORK}/report.md）:\n${report.stdout}` : "\nエージェントの報告はありません。",
);
// 人が特に読むファイル。名前の変更は、消したファイルと足したファイルに分けて挙げる（依存のファイルを別の名前にしても見逃さない）。
// diff.relative の設定やサブディレクトリからの実行に依らず、リポジトリ全体を挙げる
const changed = git("diff", "--no-relative", "--no-renames", "--name-only", "-z", `HEAD...${ref}`)
  .stdout.split("\0")
  .filter(Boolean);
const dependencies = dependencyChanges(changed, config.dependencyFiles);
const hookDir = git("rev-parse", "--path-format=absolute", "--git-path", "hooks").stdout.trim();
const hooks = hookChanges(changed, relative(root, hookDir));
const notes = [
  ...(dependencies.length ? [`- 依存のファイル（人の承認が要る）: ${dependencies.join("、")}`] : []),
  ...(hooks.length ? [`- git のフック（取り込みや push の時点で動く）: ${hooks.join("、")}`] : []),
];
console.log(
  printable(
    [
      "",
      "取り込み（git merge）は人が行います（AI エージェントは取り込みません）。取り込むと、git のフック・エージェントのフック・" +
        "検査のテストなど、受け取ったファイルが審査の前にホストの権限で動くためです。",
      `人が差分（git diff --no-relative HEAD...${ref}）を読んでから、Issue のブランチで git merge --ff-only ${ref} で取り込み、` +
        "/issue-run の手順 6（push と PR）から続けます。",
      ...(notes.length ? ["特に読むファイル:", ...notes] : []),
    ].join("\n"),
  ),
);

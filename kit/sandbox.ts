// 無人実行の隔離環境（kit/sandbox.mjs。#310）の判定。コンテナに付ける隔離の引数、作ったコンテナが隔離されているかの検査、
// 中で先に動かす確かめ（kit/sandbox/probe.mjs）に渡す内容、エージェントへの指示を決める。何も読み書きしない。
// 隔離するもの: ホストのファイル（何もマウントしない。作業ツリーとエージェントのホームはコンテナ専用のボリューム）、ホストの
// 環境変数（決めたものだけ渡す）、外への通信（内部ネットワークに置き、許可リストのプロキシだけを通す）、root の権限
/** コンテナの中の、エージェントのホーム・作業の場所（Issue の本文と報告。作業ツリーはこの下）・プロキシの port */
const CONTAINER_HOME = "/home/node";
export const WORK = "/work";
export const PROXY_PORT = 3128;

/**
 * 1 つのプロジェクト（ホーム）と、1 つの範囲（Issue の番号か、ログインの "login"。ほか）のコンテナ・ネットワーク・ボリュームの
 * 名前と、コンテナの中の作業ツリーの場所（repo）。作業ツリーの場所も Issue ごとに分ける（エージェントは、続ける会話を作業の
 * 場所で選ぶ（Claude Code の --continue など）。ホームはプロジェクトで 1 つなので、同じ場所だとほかの Issue の会話を続ける）
 */
export type Names = { home: string; network: string; proxy: string; work: string; agent: string; repo: string };

/** Docker の名前に使える形にした、プロジェクトの名前（英小文字・数字と . _ -） */
const slug = (project: string) =>
  project
    .toLowerCase()
    .replace(/[^a-z0-9_.-]+/g, "-")
    .replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, "") || "project";

export function sandboxNames(project: string, scope: number | "login"): Names {
  const base = `kit-sandbox-${slug(project)}`;
  return {
    home: `${base}-home`,
    network: `${base}-${scope}`,
    proxy: `${base}-${scope}-proxy`,
    work: `${base}-${scope}-work`,
    agent: `${base}-${scope}`,
    repo: `${WORK}/issue-${scope}`,
  };
}

/**
 * Docker の接続先（DOCKER_HOST か、今の context の接続先）が手元のソケット（unix・npipe）か。リモートの Docker（tcp・ssh）では、
 * 作業ツリー・Issue の本文・ログインがほかのマシンに置かれるので、隔離に使わない（人が決めた方式はローカルの Docker）
 */
export const localEndpoint = (endpoint: string) => /^(?:unix|npipe):\/\/./i.test(endpoint);

/** ホストにブリッジのアドレスを付けない指定。付けると、内部ネットワークのコンテナからホストのサービスに届く */
const HOSTLESS = "com.docker.network.bridge.inhibit_ipv4";

/** 内部ネットワークを作る docker の引数（外へ出られず、ホストにも届かない。プロキシのコンテナだけが外にもつながる） */
export const networkCreateArgs = (names: Names) => [
  "network",
  "create",
  "--internal",
  "-o",
  `${HOSTLESS}=true`,
  names.network,
];

/** ネットワーク（docker network inspect）が隔離に使えない点。空なら使える（違えば作り直す） */
export function networkProblems(network: unknown, names: Names) {
  const n = first(network);
  return [
    ...(n["Internal"] === true ? [] : [`ネットワーク ${names.network} が内部（外へ出られない）でない`]),
    ...(field(n, "Options")[HOSTLESS] === "true"
      ? []
      : [`ネットワーク ${names.network} でホストがアドレスを持つ（コンテナからホストに届く）`]),
  ];
}

/** イメージの名前。digest（Dockerfile とスクリプトの中身、ビルドの値の SHA-256 の 16 進）が変われば名前も変わり、作り直す */
export const imageTag = (project: string, digest: string) => `kit-sandbox-${slug(project)}:${digest.slice(0, 12)}`;

/** ブランチ（<種類>/<番号>-…）の Issue 番号。形が違えば null */
export const branchIssue = (branch: string) => {
  const issue = /^[a-z]+\/(\d+)-/.exec(branch)?.[1];
  return issue === undefined ? null : Number(issue);
};

/** 許可リストの「ホスト[:port]」を「ホスト:port」にする（port を書かなければ 443） */
const target = (host: string) => (host.includes(":") ? host : `${host}:443`).toLowerCase();

/** プロキシの URL（内部ネットワークの中から、プロキシのコンテナの名前で引く） */
const proxyUrl = (names: Names) => `http://${names.proxy}:${PROXY_PORT}`;

/** コンテナに渡す環境変数（プロキシの指定と、エージェントの設定の env）。ほかのホストの環境変数は渡さない */
export function containerEnv(names: Names, agentEnv: Record<string, string>): Record<string, string> {
  const proxy = proxyUrl(names);
  return {
    HTTPS_PROXY: proxy,
    HTTP_PROXY: proxy,
    https_proxy: proxy,
    http_proxy: proxy,
    NO_PROXY: "localhost,127.0.0.1",
    no_proxy: "localhost,127.0.0.1",
    NODE_USE_ENV_PROXY: "1",
    ...agentEnv,
  };
}

/**
 * docker create に付ける隔離の引数。ルートのファイルシステムは読み取りだけ（書けるのは /tmp と 2 つのボリューム）、権限は
 * すべて外し、root にはならず、内部ネットワークにだけつなぐ。ホストのパスはマウントしない（ボリュームは名前で指定する）。
 * work が false のもの（ログイン）は作業ツリーを見せない。workdir は今いる場所（ある場所にする。無ければ Docker が root の
 * ものとして作るため）
 */
export function isolationArgs(
  names: Names,
  env: Record<string, string>,
  work: boolean,
  workdir = work ? names.repo : CONTAINER_HOME,
): string[] {
  return [
    "--init",
    "--network",
    names.network,
    "--read-only",
    "--tmpfs",
    "/tmp:exec",
    "--cap-drop",
    "ALL",
    "--security-opt",
    "no-new-privileges",
    "--user",
    "node",
    "--mount",
    `type=volume,src=${names.home},dst=${CONTAINER_HOME}`,
    ...(work ? ["--mount", `type=volume,src=${names.work},dst=${WORK}`] : []),
    "--workdir",
    workdir,
    ...Object.entries(env).flatMap(([key, value]) => ["--env", `${key}=${value}`]),
  ];
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
/** 配列なら、その要素。違えば空 */
const items = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
/** 文字列ならそのもの。違えば空 */
const text = (value: unknown) => (typeof value === "string" ? value : "");
/** docker inspect の出力（配列）の最初のもの。形が違えば空 */
const first = (value: unknown): Record<string, unknown> => {
  const item = items(value)[0];
  return isRecord(item) ? item : {};
};
const field = (value: unknown, key: string): Record<string, unknown> => {
  const inner = isRecord(value) ? value[key] : undefined;
  return isRecord(inner) ? inner : {};
};
const strings = (value: unknown) => items(value).filter((v) => typeof v === "string");
const envKeys = (value: unknown) => strings(value).map((entry) => entry.split("=")[0]);

/** 隔離されているかを確かめるときに、コンテナに期待するもの */
export type Expected = { names: Names; volumes: string[]; env: string[] };

/**
 * 作ったコンテナ（docker inspect）が隔離されていない点。ネットワーク（docker network inspect）が内部でない・ホストに届く、ホストのパスの
 * マウントがある、権限がある、root で動く、決めていない環境変数がある（イメージの環境変数 imageEnv は除く）。空なら隔離されている
 */
export function inspectProblems(container: unknown, network: unknown, imageEnv: unknown, expected: Expected) {
  const problems = networkProblems(network, expected.names);
  const c = first(container);
  const host = field(c, "HostConfig");
  if (host["NetworkMode"] !== expected.names.network)
    problems.push(`ネットワークが ${expected.names.network} だけでない`);
  for (const mode of ["PidMode", "IpcMode", "UTSMode", "UsernsMode"]) {
    if (host[mode] === "host") problems.push(`${mode} がホストと共有`);
  }
  if (host["Privileged"] !== false) problems.push("特権で動く");
  if (host["ReadonlyRootfs"] !== true) problems.push("ルートのファイルシステムが書ける");
  if (!strings(host["CapDrop"]).some((cap) => cap.toUpperCase() === "ALL")) problems.push("権限をすべては外していない");
  if (strings(host["CapAdd"]).length) problems.push(`権限を足している（${strings(host["CapAdd"]).join(", ")}）`);
  if (!strings(host["SecurityOpt"]).some((opt) => opt.startsWith("no-new-privileges"))) {
    problems.push("権限を上げられる（no-new-privileges が無い）");
  }
  if (items(host["Devices"]).length) problems.push("ホストのデバイスを見せている");
  if (strings(host["Binds"]).length) problems.push("ホストのパスをマウントしている");
  for (const mount of items(c["Mounts"])) {
    const m = isRecord(mount) ? mount : {};
    if (m["Type"] !== "volume" || !expected.volumes.includes(text(m["Name"]))) {
      problems.push(`決めたボリューム以外をマウントしている（${text(m["Type"])} ${text(m["Destination"])}）`);
    }
  }
  const user = text(field(c, "Config")["User"]);
  if (["", "0", "root"].includes(user.split(":")[0] ?? "")) problems.push("root で動く");
  const known = new Set([...envKeys(field(first(imageEnv), "Config")["Env"]), ...expected.env, "TERM", "HOSTNAME"]);
  const extra = envKeys(field(c, "Config")["Env"]).filter((key) => !known.has(key));
  if (extra.length) problems.push(`決めていない環境変数を渡している（${extra.join(", ")}）`);
  return problems;
}

/** ホストの、個人の設定と資格情報の場所（ホームから）。隔離環境には写さず、見せない */
const PERSONAL = [".ssh", ".aws", ".config/gh", ".gitconfig", ".netrc", ".docker", ".kube", ".config/gcloud"];
/** AI エージェントの CLI の個人の設定（ホームから）。隔離環境のエージェントは、コンテナ専用のホームに自分の設定を持つ */
const AGENT_CONFIG = [".claude", ".claude.json", ".codex", ".copilot"];
/** プロキシが断るべき宛先の候補（許可リストに無い最初のものを使う。本番の API・GitHub・ほか） */
const REFUSED = ["api.cloudflare.com:443", "github.com:443", "example.com:443"];

/**
 * .claude/settings.json（settings）の permissions.deny のうち、ファイルを読む・書く道具（Read・Edit・Write）の対象。秘密の値の
 * 場所の一覧で、フック（.claude/hooks/private-files.mjs）と同じものを使う
 */
export const privatePatterns = (settings: unknown): string[] =>
  strings(field(settings, "permissions")["deny"])
    .map((rule) => /^(?:Read|Edit|Write)\((.+)\)$/.exec(rule)?.[1])
    .filter((pattern) => pattern !== undefined);

/** 確かめ（kit/sandbox/probe.mjs）に渡す内容 */
export type ProbeSpec = {
  canary: string;
  unreadable: string[];
  readOnly: string[];
  writable: string[];
  direct: string[];
  unresolvable: string[];
  proxy: string;
  refused: string;
  allowed: string;
};

/**
 * 確かめに渡す内容。読めてはいけないもの: ダミーの値のファイル（canaryFile。ホストに置く）、ホストの個人の設定と資格情報
 * （ホストのホームのパスと、写していないことを示すコンテナのホームのパス）、秘密の値の場所（.claude/settings.json の deny の
 * Read・Edit・Write の対象のうち、glob の無いもの。~/ はホストとコンテナのホーム、/ は作業ツリー、// は絶対パス）
 */
export function probeSpec(o: {
  names: Names;
  canary: string;
  canaryFile: string;
  hostHome: string;
  privatePatterns: string[];
  allow: string[];
  work: boolean;
}): ProbeSpec {
  const home = o.hostHome.replace(/\/+$/, "");
  const at = (base: string, rest: string) => `${base}/${rest}`;
  const privatePaths = o.privatePatterns
    .map((p) => p.replace(/\/\*\*$/, ""))
    .filter((p) => !/[*?[]/.test(p))
    .flatMap((p) =>
      p.startsWith("~/")
        ? [at(home, p.slice(2)), at(CONTAINER_HOME, p.slice(2))]
        : p.startsWith("//")
          ? [p.slice(1)]
          : p.startsWith("/")
            ? [at(o.names.repo, p.slice(1))]
            : [],
    );
  const allowed = o.allow.map(target);
  const refused = REFUSED.find((t) => !allowed.includes(t)) ?? "example.invalid:443";
  return {
    canary: o.canary,
    unreadable: [
      o.canaryFile,
      ...[...PERSONAL, ...AGENT_CONFIG].map((p) => at(home, p)),
      ...PERSONAL.map((p) => at(CONTAINER_HOME, p)),
      ...privatePaths,
    ],
    readOnly: ["/", "/usr", "/opt/kit-sandbox", "/home"],
    writable: [o.work ? WORK : CONTAINER_HOME],
    direct: ["1.1.1.1:443", refused],
    // 中では外の名前を引けない（名前の問い合わせで外へ持ち出せないように。名前はプロキシが引く）
    unresolvable: [refused, allowed[0] ?? ""].map((t) => t.replace(/:\d+$/, "")).filter(Boolean),
    proxy: proxyUrl(o.names),
    refused,
    allowed: allowed[0] ?? "",
  };
}

/** 変わったファイル（changed）のうち、依存のファイル（kit.config.json の dependencyFiles。リポジトリの直下からのパス）のもの */
export const dependencyChanges = (changed: string[], dependencyFiles: string[]) =>
  changed.filter((file) => dependencyFiles.includes(file));

/**
 * 変わったファイル（changed）のうち、git のフックのもの。hooks は、ホストで有効なフックの場所の、作業ツリーの直下からの相対パス
 * （git rev-parse --git-path hooks）。作業ツリーの中にあれば、取り込んだコミットのフックが、取り込み（post-merge など）や push
 * （pre-push）の時点で、ホストの権限で動く（作業ツリーの外（.. で始まる）なら、どの変更のパスとも合わない）。空なら作業ツリーの直下
 */
export const hookChanges = (changed: string[], hooks: string) =>
  changed.filter((file) => (hooks ? file.startsWith(`${hooks}/`) : !file.includes("/")));

/** 32 ビットの FNV-1a を 16 進 8 桁で（名前を分けるための短い印。暗号の強さは要らない） */
function shortHash(text: string) {
  let hash = 0x811c9dc5;
  for (const byte of new TextEncoder().encode(text)) hash = Math.imul(hash ^ byte, 0x01000193) >>> 0;
  return hash.toString(16).padStart(8, "0");
}

/**
 * プロジェクトの名前（sandboxNames に渡す）: origin（資格情報を除いた URL）の最後の部分と、URL 全体の短い印。Issue の番号は
 * リポジトリごとなので、ディレクトリ名ではなく origin で分ける（名前が同じ別のリポジトリと、ログイン・会話・作業ツリーを取り違え
 * ない）。同じリポジトリの別の複製と worktree は、同じプロジェクトになる
 */
export function projectName(remote: string) {
  const last = remote.replace(/\/+$/, "").split(/[/:]/).at(-1) ?? "";
  return `${last.replace(/\.git$/, "")}-${shortHash(remote)}`;
}

/** origin の URL から、利用者名とパスワード（トークン）を除いたもの。隔離環境に資格情報を渡さないため */
export function publicRemote(url: string) {
  if (!/^https?:\/\//i.test(url)) return url;
  const parsed = new URL(url);
  parsed.username = "";
  parsed.password = "";
  return parsed.toString();
}

/**
 * 端末に出してよい文字だけにする（タブと改行のほかの制御文字を除く）。隔離環境の中のエージェントが書いた文で、ホストの端末を
 * 操らせない（エスケープシーケンスで表示を偽る、端末の機能を呼ぶなど）
 */
export const printable = (text: string) => text.replace(/(?![\t\n])\p{Cc}/gu, "");

/** gh issue view --json title,body,comments の出力を、エージェントに渡す Markdown にする */
export function issueText(issue: number, json: unknown) {
  const v = isRecord(json) ? json : {};
  return [
    `# #${issue} ${text(v["title"])}`,
    "",
    text(v["body"]),
    ...items(v["comments"]).flatMap((c) => {
      const comment = isRecord(c) ? c : {};
      return ["", `## コメント（${text(field(comment, "author")["login"])}）`, "", text(comment["body"])];
    }),
    "",
  ].join("\n");
}

/** エージェントへの最初の指示。PR の作成の前まで（手順 4・5）を、GitHub に触れずに行わせる */
export const agentPrompt = (issue: number) =>
  [
    `Issue #${issue} を、この隔離環境の中で、人を待たずに進めてください。Issue の本文とコメントは ${WORK}/issue.md にあります（人が承認済み）。`,
    "AGENTS.md に従い、.agents/skills/issue-run/SKILL.md の手順 4 と 5 だけを行って、今のブランチにコミットしてください。",
    "この環境は GitHub と本番に通信できず、その資格情報もありません。push・PR の作成・Issue の操作・起票はしないでください（このあとホストが行います）。",
    "ブラウザを使う確かめ（e2e・画面写真）はこの環境では動かないので、行わずに、ホストで行うものとして報告に書いてください。",
    "依存の追加・更新は人の承認が要るので行わず、要るなら報告に書いてください（ここでは承認を求められません）。",
    `人の判断が要る点と、範囲外で見つけた問題は、決めずに報告に書いてください。最後に、行ったこと・検査の結果・人に聞くことを ${WORK}/report.md に日本語で書いて終えてください。`,
  ].join("\n");

/** 止めたあとに続けさせる指示 */
export const resumePrompt = (issue: number) =>
  `中断したところから、Issue #${issue} の同じ指示を続けてください。終わっていれば、${WORK}/report.md を今の状態に合わせて終えてください。`;

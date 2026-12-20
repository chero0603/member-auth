// kit.config.json の形。このリポジトリに固有の値（Project、コマンド、依存のファイル、セキュリティの審査が要るパス、
// 本番に出るファイル、文書、抑止の書き方、ミューテーションテスト、正しさの審査）を 1 か所に集め、kit/ のスクリプトとフックは
// ここからだけ読む。
// ほかのプロジェクトへ持ち出すときは、このファイルの値を替える（読み込みは kit/load-config.mjs）

/** kit.config.json の中身 */
export type KitConfig = {
  /** Issue を管理する GitHub の Project（owner はユーザーか organization）。GitHub の流れ（github のプリセット）を使わなければ書かない */
  project?: { owner: string; number: number };
  /**
   * 依存を入れる・検査（Stop フック）・通しの確かめ（node kit/verify.mjs）・秘密の値の検査（どれもシェルで実行する）
   */
  commands: {
    install: string;
    ciInstall?: string;
    decisions?: string;
    fast?: string;
    check: string;
    test: string;
    secrets: string;
  };
  /** 依存を決めるファイル（変えると依存の承認が要り、node kit/verify.mjs が入れ直す） */
  dependencyFiles: string[];
  /** 手元の確かめを CI と同じ Node の版で行うための、版を書いたファイル（Node を使わないプロジェクトでは書かない） */
  nodeVersionFile?: string;
  /** 変えた PR でセキュリティの審査も行うパス（/ で終わるものはディレクトリ） */
  securityReviewPaths: string[];
  /**
   * 本番に出るファイル（/ で終わるものはディレクトリ）。deployed タグからここに変更があればデプロイが要る
   * （node kit/deploy-pending.mjs）。本番にデプロイしないプロジェクトでは書かない
   */
  deployPaths?: string[];
  /**
   * 業務ルールの正本、開発の進め方（GitHub の流れを使うとき）、人と Claude Code の両方が読む文書（1 ファイルの上限をかける。
   * ディレクトリも可）と、依存の更新の PR を審査するときの、このリポジトリに固有の観点（あれば。Dependabot の PR の審査役に渡す）
   */
  docs: { rules: string; devProcess?: string; shared: string[]; dependencyReview?: string };
  /** 抑止の書き方の検査（kit/check-bypass.mjs）。extensions の拡張子のファイルで、pattern（正規表現）に当たる行を止める */
  bypass: { extensions: string[]; patterns: { pattern: string; why: string }[] };
  /**
   * ミューテーションテスト（kit/analyze-mutation.mjs が行う。書かなければ行わない）。PR が paths（/ で
   * 終わるものはディレクトリ）にある extensions の拡張子のファイル（exclude に書いたファイルとディレクトリは除く。画面の見た目だけの
   * ファイルなど）を変えたときだけ、command（空白で区切ったコマンド。シェルを
   * 通さない）の後ろに、変えた行の範囲（「ファイル:始めの行-終わりの行」）を 1 つずつ引数に付けて実行し、標準出力を
   * 生き残った変異（1 行に 1 つ、「ファイル:行:桁 変異」。無ければ何も出さない）として読む。失敗は 0 以外の終了コードで知らせる。command は作業ツリーのファイルを書き換えてよいが、終わるまでに元に戻す
   */
  mutation?: { paths: string[]; extensions: string[]; exclude?: string[]; command: string };
  /**
   * バグ修正（fix/）の PR で、足した・変えたテストが修正前のコードで落ちるかを、審査の前に確かめるときの、テストの場所
   * （kit/review-input.mjs が行う。書かなければ行わない）。paths・extensions に当たるファイルを command（空白で区切ったコマンド。
   * シェルを通さない）の後ろに付けて実行し、0 以外の終了コードを落ちたと読む。support は、テストを読み込む・支えるファイル。
   * paths と support にあるものは、実行のあいだも PR のまま残す。support だけの変更は、テストの変更と数えない
   */
  regressionTests?: { paths: string[]; extensions: string[]; support?: string[]; command: string }[];
  /**
   * 正しさの審査（/pr-merge の「2. 審査」）を行うコマンド。後ろに kit/review-input.mjs が出したパスを付けて実行する。0 で
   * 終われば標準出力が審査の結果、3 で終われば使えない（標準出力が理由）ので、CLI ごとの代わり（docs/dev-process.md の
   * 「審査の動かし方」）に戻す。書かなければ、その代わりで審査する（ほかのモデルなど、どの環境にもあるとは限らない審査を、
   * 無くても進められる形で使う）
   */
  codeReview?: string;
  /**
   * 移植先が、承認した計画で kit から外したファイルのパス（/ で終わるものはディレクトリ。.claude/hooks/ のスクリプトなら、それを
   * 呼ぶフックも外れる）。書き出し・--update で写さず、診断で必須にしない（kit/export.ts の isOmitted・withoutOmitted）。保護
   * （OMIT_GUARDS）は外せない
   */
  omit?: string[];
  /**
   * 無人実行の隔離環境（kit/sandbox.mjs。書かなければ使えない）。packages はイメージに足す OS のパッケージ（検査に要るもの）、
   * allow はコンテナから外へ通す「ホスト[:port]」（エージェントの API とログイン、パッケージの取得元。ほかは断る）。agent は中で
   * 動かすエージェントの CLI で、install はイメージに入れるシェルのコマンド（版を固定する）、env は渡す環境変数、login・status・
   * run・resume は、ログイン・ログイン済みか（0 で済み）・最初の指示を後ろに付けて動かす・続きの指示を付けて動かすコマンド
   * （シェルを通さない配列）
   */
  sandbox?: {
    packages?: string[];
    allow: string[];
    agent: {
      install: string;
      env?: Record<string, string>;
      login: string[];
      status: string[];
      run: string[];
      resume: string[];
    };
  };
};

export const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const isText = (v: unknown): v is string => typeof v === "string" && v !== "";
const isTexts = (v: unknown): v is string[] => Array.isArray(v) && v.length > 0 && v.every(isText);
const isNumber = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v > 0;
const isRegExp = (v: unknown): v is string => {
  if (!isText(v)) return false;
  try {
    new RegExp(v);
    return true;
  } catch {
    return false;
  }
};

/**
 * omit で外せない保護（/ で終わるものはディレクトリ）。Git のフック（コミット前の検査と、main への直接 push の拒否）、直接のマージ・
 * 秘密の値のファイル・確かめの迂回を止めるフックとそれが読むもの、Codex への配線、kit の道具。外すと止める層が気づかれずに消える
 */
export const OMIT_GUARDS = [
  ".githooks/",
  "kit/",
  ".codex/hooks.json",
  ".claude/hooks/agent-io.mjs",
  ".claude/hooks/agent-policy.mjs",
  ".claude/hooks/merge-gate.mjs",
  ".claude/hooks/private-files.mjs",
  ".claude/hooks/shell-commands.mjs",
];

/** a と b のどちらかが、もう一方を含むか（/ で終わるものはディレクトリ） */
const overlaps = (a: string, b: string) =>
  a === b || (a.endsWith("/") && b.startsWith(a)) || (b.endsWith("/") && a.startsWith(b));

/** omit（kit.config.json の。形が違えば空として扱う）のうち、保護（OMIT_GUARDS）を外すもの */
export const guardsIn = (omit: unknown): string[] =>
  Array.isArray(omit)
    ? omit.filter((entry): entry is string => isText(entry) && OMIT_GUARDS.some((guard) => overlaps(entry, guard)))
    : [];

/** kit.config.json を確かめる。形が正しければ config、違えば足りない・形の違う項目の名前（problems） */
export function parseKitConfig(raw: unknown): { config: KitConfig } | { problems: string[] } {
  const problems: string[] = [];
  /** path の値が ok なら返し、違えば problems に足して undefined を返す */
  const need = <T>(path: string, value: unknown, ok: (v: unknown) => v is T, kind: string): T | undefined => {
    if (ok(value)) return value;
    problems.push(`${path}（${kind}）`);
    return undefined;
  };
  const root = isRecord(raw) ? raw : {};
  const section = (name: string) => {
    const value = root[name];
    return isRecord(value) ? value : {};
  };
  const project = root["project"] === undefined ? undefined : section("project");
  const commands = section("commands");
  const docs = section("docs");
  const bypass = section("bypass");
  const command = (name: string) => need(`commands.${name}`, commands[name], isText, "文字列");
  const isList = (v: unknown): v is unknown[] => Array.isArray(v) && v.length > 0;
  const patterns = need("bypass.patterns", bypass["patterns"], isList, "1 つ以上の配列")?.map((p: unknown, i) => {
    const entry = isRecord(p) ? p : {};
    const pattern = need(`bypass.patterns[${i}].pattern`, entry["pattern"], isRegExp, "正規表現の文字列");
    const why = need(`bypass.patterns[${i}].why`, entry["why"], isText, "文字列");
    return pattern && why ? { pattern, why } : undefined;
  });
  const nodeVersionFile = root["nodeVersionFile"];
  if (nodeVersionFile !== undefined) need("nodeVersionFile", nodeVersionFile, isText, "文字列");
  const deployPaths = root["deployPaths"];
  if (deployPaths !== undefined) need("deployPaths", deployPaths, isTexts, "文字列の配列");
  const devProcess = docs["devProcess"];
  if (devProcess !== undefined) need("docs.devProcess", devProcess, isText, "文字列");
  const dependencyReview = docs["dependencyReview"];
  if (dependencyReview !== undefined) need("docs.dependencyReview", dependencyReview, isText, "文字列");
  const mutation = root["mutation"] === undefined ? undefined : section("mutation");
  const mutationPaths = mutation && need("mutation.paths", mutation["paths"], isTexts, "文字列の配列");
  const mutationExtensions = mutation && need("mutation.extensions", mutation["extensions"], isTexts, "文字列の配列");
  const mutationExclude = mutation?.["exclude"];
  if (mutationExclude !== undefined) need("mutation.exclude", mutationExclude, isTexts, "文字列の配列");
  const mutationCommand = mutation && need("mutation.command", mutation["command"], isText, "文字列");
  const regression = root["regressionTests"];
  const regressionTests =
    regression === undefined
      ? undefined
      : need("regressionTests", regression, isList, "1 つ以上の配列")?.map((t: unknown, i) => {
          const entry = isRecord(t) ? t : {};
          const support = entry["support"];
          if (support !== undefined) need(`regressionTests[${i}].support`, support, isTexts, "文字列の配列");
          return {
            ...(isTexts(support) ? { support } : {}),
            paths: need(`regressionTests[${i}].paths`, entry["paths"], isTexts, "文字列の配列"),
            extensions: need(`regressionTests[${i}].extensions`, entry["extensions"], isTexts, "文字列の配列"),
            command: need(`regressionTests[${i}].command`, entry["command"], isText, "文字列"),
          };
        });
  const codeReview = root["codeReview"];
  if (codeReview !== undefined) need("codeReview", codeReview, isText, "文字列");
  const omit = root["omit"];
  const isOmit = (v: unknown): v is string[] => Array.isArray(v) && v.every(isText);
  if (omit !== undefined) need("omit", omit, isOmit, "文字列の配列");
  for (const entry of guardsIn(omit))
    problems.push(`omit の ${entry}（外せない保護を外します。Git のフックは .githooks/ に 1 つにまとめます）`);
  const sandbox = root["sandbox"] === undefined ? undefined : parseSandbox(section("sandbox"), need);
  const config = {
    project: project && {
      owner: need("project.owner", project["owner"], isText, "文字列"),
      number: need("project.number", project["number"], isNumber, "正の整数"),
    },
    commands: {
      install: command("install"),
      decisions: commands["decisions"] === undefined ? undefined : command("decisions"),
      ciInstall: commands["ciInstall"] === undefined ? undefined : command("ciInstall"),
      check: command("check"),
      fast: commands["fast"] === undefined ? undefined : command("fast"),
      test: command("test"),
      secrets: command("secrets"),
    },
    dependencyFiles: need("dependencyFiles", root["dependencyFiles"], isTexts, "文字列の配列"),
    securityReviewPaths: need("securityReviewPaths", root["securityReviewPaths"], isTexts, "文字列の配列"),
    docs: {
      rules: need("docs.rules", docs["rules"], isText, "文字列"),
      shared: need("docs.shared", docs["shared"], isTexts, "文字列の配列"),
    },
    bypass: { extensions: need("bypass.extensions", bypass["extensions"], isTexts, "文字列の配列"), patterns },
  };
  if (problems.length) return { problems };
  // problems が空なら、どの項目も確かめ済みで、undefined は残っていない
  const checked = <T>(v: T | undefined): T => {
    if (v === undefined) throw new Error("kit.config.json の確かめに漏れがあります");
    return v;
  };
  return {
    config: {
      ...(config.project
        ? { project: { owner: checked(config.project.owner), number: checked(config.project.number) } }
        : {}),
      commands: {
        install: checked(config.commands.install),
        ...(config.commands.decisions ? { decisions: config.commands.decisions } : {}),
        ...(config.commands.ciInstall ? { ciInstall: config.commands.ciInstall } : {}),
        check: checked(config.commands.check),
        ...(config.commands.fast ? { fast: config.commands.fast } : {}),
        test: checked(config.commands.test),
        secrets: checked(config.commands.secrets),
      },
      dependencyFiles: checked(config.dependencyFiles),
      ...(isText(nodeVersionFile) ? { nodeVersionFile } : {}),
      securityReviewPaths: checked(config.securityReviewPaths),
      ...(isTexts(deployPaths) ? { deployPaths } : {}),
      docs: {
        rules: checked(config.docs.rules),
        ...(isText(devProcess) ? { devProcess } : {}),
        shared: checked(config.docs.shared),
        ...(isText(dependencyReview) ? { dependencyReview } : {}),
      },
      bypass: { extensions: checked(config.bypass.extensions), patterns: checked(config.bypass.patterns).map(checked) },
      ...(mutation
        ? {
            mutation: {
              paths: checked(mutationPaths),
              extensions: checked(mutationExtensions),
              ...(isTexts(mutationExclude) ? { exclude: mutationExclude } : {}),
              command: checked(mutationCommand),
            },
          }
        : {}),
      ...(regressionTests
        ? {
            regressionTests: regressionTests.map((t) => ({
              ...t,
              paths: checked(t.paths),
              extensions: checked(t.extensions),
              command: checked(t.command),
            })),
          }
        : {}),
      ...(isText(codeReview) ? { codeReview } : {}),
      ...(isOmit(omit) ? { omit } : {}),
      ...(sandbox ? { sandbox } : {}),
    },
  };
}

type Need = <T>(path: string, value: unknown, ok: (v: unknown) => v is T, kind: string) => T | undefined;
/** 環境変数の名前から値（文字列）への対応 */
const isEnv = (v: unknown): v is Record<string, string> =>
  isRecord(v) && Object.entries(v).every(([key, value]) => /^[A-Za-z_]\w*$/.test(key) && typeof value === "string");

/** kit.config.json の sandbox。形が違う項目は need で problems に足し、そのときは undefined */
function parseSandbox(sandbox: Record<string, unknown>, need: Need): KitConfig["sandbox"] {
  const packages = sandbox["packages"];
  if (packages !== undefined) need("sandbox.packages", packages, isTexts, "文字列の配列");
  const allow = need("sandbox.allow", sandbox["allow"], isTexts, "文字列の配列");
  const agent = isRecord(sandbox["agent"]) ? sandbox["agent"] : {};
  const install = need("sandbox.agent.install", agent["install"], isText, "文字列");
  const env = agent["env"];
  if (env !== undefined) need("sandbox.agent.env", env, isEnv, "環境変数の名前から文字列への対応");
  const [login, status, run, resume] = ["login", "status", "run", "resume"].map((name) =>
    need(`sandbox.agent.${name}`, agent[name], isTexts, "文字列の配列"),
  );
  if (!allow || !install || !login || !status || !run || !resume) return undefined;
  return {
    ...(isTexts(packages) ? { packages } : {}),
    allow,
    agent: { install, ...(isEnv(env) ? { env } : {}), login, status, run, resume },
  };
}

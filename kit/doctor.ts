// kit の導入状態の診断（kit/doctor.mjs が使う）。書き出した先のファイル・設定・道具を、設定不足・参照切れ（必須。どちらかが
// あれば失敗）、未対応（任意の機能で、この環境では使えないもの）、実機確認待ち（この診断では確かめられないもの）に分ける。
// 設定の値は秘密を含みうるので、出すのはパスと項目の名前だけにする。GitHub の流れ（github のプリセット）に要るもの（gh、
// kit.config.json の project と commands.decisions、Project とマージの条件の確認）は、github を選んだときだけ確かめる。
// kit.config.json の omit で移植先が外したもの（ファイル・フック・権限の規則）は必須にせず、代わりが働いているかを人が確かめる
// ものとして挙げる
import { isRecord, parseKitConfig } from "./config.ts";
import {
  addSettings,
  createdPaths,
  isOmitted,
  missingSettings,
  omitOf,
  parseKitVersion,
  parseManifest,
  presetEntries,
  settingsFiles,
  withoutOmitted,
  type Manifest,
} from "./export.ts";

/** 診断が読むもの（読み取りだけ。パスはリポジトリの直下から） */
export type Probe = {
  /** ふつうのファイルの中身（無いか、ファイルでなければ null） */
  read: (path: string) => string | null;
  /** path があるか（シンボリックリンクは先をたどる） */
  exists: (path: string) => boolean;
  /** path がシンボリックリンクか */
  isLink: (path: string) => boolean;
  /** git の core.hooksPath（無いか読めなければ null） */
  hooksPath: string | null;
  /** PATH に name の実行ファイルがあるか */
  onPath: (name: string) => boolean;
};

/** 区分ごとの項目 */
export type Findings = { missing: string[]; broken: string[]; unsupported: string[]; manual: string[] };

const AGENT_CLIS = ["claude", "codex", "copilot"];
const GITHUB = "github";
/** スクリプトのパスの形（リポジトリの直下からの相対パス） */
const SCRIPT = /^[\w.-]+(?:\/[\w.-]+)+\.(?:mjs|cjs|js|ts|sh|py)$/;
/** スクリプトの形の語（先頭に何が付いていてもよい） */
const SCRIPT_LIKE = /\.(?:mjs|cjs|js|ts|sh|py)$/;
/** リポジトリの直下を指す書き方（取り除くと、直下からの相対パスになる） */
const ROOT_PREFIX = /(?:\$\{CLAUDE_PROJECT_DIR\}|\$CLAUDE_PROJECT_DIR|\$\(git rev-parse --show-toplevel\))\//g;
/** 出してよい語（パスの文字だけでできている。URL・代入など、秘密を含みうる語を除く） */
const PATH_CHARS = /^[\w./~-]+$/;

const isText = (v: unknown): v is string => typeof v === "string" && v !== "";
const texts = (v: unknown): string[] => (Array.isArray(v) ? v.filter(isText) : []);
const field = (v: unknown, name: string): unknown => (isRecord(v) ? v[name] : undefined);
const parseJson = (text: string | null): unknown => {
  if (text === null) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

/** JSON の中の "command" の文字列（フックの設定の形を問わず集める） */
const commandsIn = (value: unknown): string[] => {
  if (Array.isArray(value)) return value.flatMap(commandsIn);
  if (!isRecord(value)) return [];
  return Object.entries(value).flatMap(([key, v]) => (key === "command" && isText(v) ? [v] : commandsIn(v)));
};

/** 選んだプリセット（.kit-version から）。読めなければ設定不足に足して null */
const presetsOf = (probe: Probe, missing: string[]): string[] | null => {
  const text = probe.read(".kit-version");
  const version = text === null ? null : parseKitVersion(text);
  if (version === null) {
    missing.push(
      ".kit-version が無いか、1 行目がコミットの形ではありません（node kit/export.mjs で書き出してください）",
    );
    return null;
  }
  if (version.presets === null) {
    missing.push(".kit-version にプリセットの記録（presets: の行）がありません");
    return null;
  }
  return version.presets;
};

/**
 * 書き出したはずのファイル（中核・選んだプリセット・ひな形。omit で外したものを除く）。リンクの先が無ければ参照切れ、無ければ
 * 設定不足
 */
const checkFiles = (probe: Probe, manifest: Manifest, presets: string[], omit: string[], f: Findings) => {
  const entries = [...manifest.core.files, ...presetEntries(manifest, presets), ...createdPaths(manifest, presets)];
  for (const entry of new Set(entries)) {
    if (isOmitted(omit, entry)) continue;
    const path = entry.replace(/\/$/, "");
    if (probe.exists(path)) continue;
    if (probe.isLink(path)) f.broken.push(`${path}（シンボリックリンクの先がありません）`);
    else f.missing.push(`${entry} がありません（node kit/export.mjs で書き出したファイル）`);
  }
};

/** .claude/settings.json に、中核と選んだプリセットの規則（omit で外したものを除く）があるか */
const checkSettings = (probe: Probe, manifest: Manifest, presets: string[], omit: string[], f: Findings) => {
  const required = withoutOmitted(
    settingsFiles(manifest, presets)
      .map((file) => parseJson(probe.read(file)))
      .reduce<Record<string, unknown>>(addSettings, {}),
    omit,
  );
  const settings = parseJson(probe.read(".claude/settings.json"));
  if (!isRecord(settings)) {
    f.missing.push(".claude/settings.json が無いか、JSON のオブジェクトとして読めません");
    return;
  }
  for (const rule of missingSettings(required, settings))
    f.missing.push(`.claude/settings.json に規則がありません: ${rule}`);
};

/** kit.config.json の必須項目（github は、GitHub の流れを選んだか）。読めた中身（読めなければ undefined） */
const checkConfig = (probe: Probe, github: boolean, f: Findings): unknown => {
  const raw = parseJson(probe.read("kit.config.json"));
  if (!isRecord(raw)) {
    f.missing.push("kit.config.json が無いか、JSON のオブジェクトとして読めません");
    return undefined;
  }
  const parsed = parseKitConfig(raw);
  if ("problems" in parsed) for (const problem of parsed.problems) f.missing.push(`kit.config.json の ${problem}`);
  if (!github) return raw;
  if (raw["project"] === undefined)
    f.missing.push("kit.config.json の project（Issue を管理する GitHub の Project。GitHub の流れで使います）");
  if (field(field(raw, "docs"), "devProcess") === undefined)
    f.missing.push("kit.config.json の docs.devProcess（開発の流れの文書。GitHub の流れのスキルと審査が読みます）");
  if (field(field(raw, "commands"), "decisions") === undefined)
    f.missing.push(
      "kit.config.json の commands.decisions（CI の decisions ジョブが実行するコマンド。無いと CI が失敗します）",
    );
  return raw;
};

/** kit.config.json が指すファイルとディレクトリ */
const checkConfigPaths = (probe: Probe, raw: unknown, f: Findings) => {
  const docs = field(raw, "docs");
  const mutation = field(raw, "mutation");
  const regression = field(raw, "regressionTests");
  const refs: [string, string[]][] = [
    ["docs.rules", texts([field(docs, "rules")])],
    ["docs.devProcess", texts([field(docs, "devProcess")])],
    ["docs.dependencyReview", texts([field(docs, "dependencyReview")])],
    ["docs.shared", texts(field(docs, "shared"))],
    ["nodeVersionFile", texts([field(raw, "nodeVersionFile")])],
    ["mutation.paths", texts(field(mutation, "paths"))],
    ...(Array.isArray(regression) ? regression : []).flatMap((entry, i): [string, string[]][] => [
      [`regressionTests[${i}].paths`, texts(field(entry, "paths"))],
      [`regressionTests[${i}].support`, texts(field(entry, "support"))],
    ]),
  ];
  for (const [name, paths] of refs)
    for (const path of paths)
      if (!probe.exists(path.replace(/\/$/, "")))
        f.broken.push(`kit.config.json の ${name} が指す ${path} がありません`);
  if (mutation === undefined) f.unsupported.push("kit.config.json に mutation が無いので、変異テストを行いません");
  if (regression === undefined)
    f.unsupported.push(
      "kit.config.json に regressionTests が無いので、バグ修正のテストが修正前に落ちるかを確かめません",
    );
};

/**
 * フックの設定が呼ぶスクリプト。リポジトリの直下からの相対パス（直下を指す変数の後ろを含む）だけを確かめ、絶対パス・~・
 * ほかの変数の後ろのものは、この診断では場所が決まらないので実機確認待ちに回す。URL など、パスの文字だけでできていない語は
 * 秘密を含みうるので、件数だけを出す
 */
const checkHookScripts = (probe: Probe, f: Findings) => {
  for (const file of [".claude/settings.json", ".codex/hooks.json"]) {
    const words = commandsIn(parseJson(probe.read(file))).flatMap((command) =>
      command.replace(ROOT_PREFIX, "").split(/[\s"';&|]+/),
    );
    let hidden = 0;
    for (const word of new Set(words.filter((w) => SCRIPT_LIKE.test(w)))) {
      if (SCRIPT.test(word)) {
        if (!probe.exists(word)) f.broken.push(`${file} のフックが呼ぶ ${word} がありません`);
      } else if (PATH_CHARS.test(word))
        f.manual.push(`${file} のフックが呼ぶ ${word} があるか（リポジトリの外を指すので確かめていません）`);
      else hidden++;
    }
    if (hidden > 0)
      f.manual.push(
        `${file} のフックが呼ぶ、ほかに ${hidden} 件のスクリプトがあるか（パスの形でないので値を伏せています）`,
      );
  }
};

/** 導入状態を診断する */
export function diagnose(probe: Probe): Findings {
  const f: Findings = { missing: [], broken: [], unsupported: [], manual: [] };
  const parsed = parseManifest(parseJson(probe.read("kit/manifest.json")));
  const presets = presetsOf(probe, f.missing);
  const github = presets?.includes(GITHUB) === true;
  const omit = omitOf(parseJson(probe.read("kit.config.json")));
  if ("problems" in parsed) f.missing.push(`kit/manifest.json が無いか、形が違います: ${parsed.problems.join("、")}`);
  else if (presets !== null) {
    checkFiles(probe, parsed.manifest, presets, omit, f);
    checkSettings(probe, parsed.manifest, presets, omit, f);
  }
  const raw = checkConfig(probe, github, f);
  if (raw !== undefined) checkConfigPaths(probe, raw, f);
  if (!probe.exists("AGENTS.md")) f.broken.push("AGENTS.md がありません（スキルと文書が参照します）");
  checkHookScripts(probe, f);
  if (probe.hooksPath !== ".githooks" && !isOmitted(omit, ".githooks/"))
    f.missing.push("git の core.hooksPath が .githooks ではありません（git config core.hooksPath .githooks）");
  for (const tool of github ? ["git", "gh"] : ["git"])
    if (!probe.onPath(tool)) f.missing.push(`${tool} が PATH にありません`);
  if (!AGENT_CLIS.some(probe.onPath))
    f.unsupported.push(
      `AI エージェントの CLI（${AGENT_CLIS.join("・")}）が PATH に無いので、スキルの手順を動かせません`,
    );
  if (github)
    f.manual.push(
      "GitHub の Project の Settings の Workflows で、「Item added to project」と「Item closed」が有効か（API では読めません）",
      "既定ブランチのマージの条件（ブランチの保護かルールセット）で、CI の ci と decisions のジョブを必須にしているか",
    );
  f.manual.push("使う AI エージェントの CLI で、フックが動くか（拒否される操作を 1 回試す）");
  if (omit.length)
    f.manual.push(
      `kit.config.json の omit で外した次のものの代わり（移植先の検査・フックなど）が働いているか: ${omit.join("、")}`,
    );
  if (probe.exists(".codex/hooks.json"))
    f.manual.push(
      "Codex で .codex/hooks.json のフックが有効か（Codex の個人設定にあり、この診断は個人設定を読みません）",
    );
  return f;
}

/** 必須の不足（設定不足と参照切れ）の数 */
export const requiredCount = (f: Findings): number => f.missing.length + f.broken.length;

/** 画面に出す文。区分の見出しの下に、1 行ずつ字下げした項目（空の区分は出さない） */
export function formatFindings(f: Findings): string {
  const sections: [string, string[]][] = [
    ["設定不足（必須。直すまで kit の流れは動きません）", f.missing],
    ["参照切れ（必須。設定が指すファイルがありません）", f.broken],
    ["未対応（任意。この環境では使えない機能）", f.unsupported],
    ["実機確認待ち（この診断では確かめられないので、人が確かめる）", f.manual],
  ];
  const body = sections
    .filter(([, items]) => items.length)
    .map(([title, items]) => [`${title}:`, ...items.map((item) => `  ${item}`)].join("\n"));
  const count = requiredCount(f);
  const result = count
    ? `結果: 必須の不足が ${count} 件あります。直してから、もう一度 node kit/doctor.mjs を実行してください。`
    : "結果: 必須の不足はありません。";
  return [...body, result].join("\n");
}

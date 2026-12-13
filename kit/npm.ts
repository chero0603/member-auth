// npm の依存の判定（kit/npm-install.mjs が使う）。package-lock.json の形と、入れ直しが要るか。
// npm を使わないプロジェクトでは、kit.config.json の commands.install をそのプロジェクトのコマンドに替え、このファイルは使わない
import { isRecord } from "./config.ts";

/** 依存を入れるレジストリ（npm の既定。.npmrc で変えていない） */
const REGISTRY = "https://registry.npmjs.org/";
const NODE_MODULES = "node_modules/";
const SHA512 = /^sha512-[A-Za-z0-9+/]+={0,2}$/;
// URL を組み立てる前に、名前と版に URL の区切り（/ の余分・..・? など）が入っていないことを確かめる
const PACKAGE_NAME = /^(?:@[\w~-][\w.~-]*\/)?[\w~-][\w.~-]*$/;
const SEMVER = /^\d+\.\d+\.\d+(?:-[\dA-Za-z-]+(?:\.[\dA-Za-z-]+)*)?(?:\+[\dA-Za-z-]+(?:\.[\dA-Za-z-]+)*)?$/;

/** lockfile のパッケージ 1 つ（path は node_modules/… の場所）の問題。レジストリの決まった形なら空 */
function packageProblems(path: string, entry: Record<string, unknown>): string[] {
  if (entry["link"] === true) return [`${path}: レジストリから入るパッケージではありません（リンクなど）`];
  // 名前は場所から取る（別名 "npm:<本当の名前>@<版>" の name の欄は使わない。別名は resolved が合わずに止まる）
  const name = path.slice(path.lastIndexOf(NODE_MODULES) + NODE_MODULES.length);
  const { version, resolved, integrity } = entry;
  const problems: string[] = [];
  const wanted =
    typeof version === "string" && SEMVER.test(version) && PACKAGE_NAME.test(name)
      ? `${REGISTRY}${name}/-/${name.slice(name.lastIndexOf("/") + 1)}-${version}.tgz`
      : "";
  if (!wanted || resolved !== wanted) {
    const actual = typeof resolved === "string" ? resolved : "なし";
    problems.push(
      `${path}: resolved が、レジストリの決まった URL（${wanted || "名前か版が決まった形ではありません"}）ではありません（${actual}）`,
    );
  }
  if (typeof integrity !== "string" || !SHA512.test(integrity)) {
    problems.push(`${path}: integrity が sha512 ではありません`);
  }
  return problems;
}

/**
 * package-lock.json の形の検査。依存を入れる前に行い、レジストリの決まった形でないパッケージを挙げる（無ければ空）。
 * すべてのパッケージが、名前と版で決まるレジストリの URL から入り、sha512 の integrity を持つことを確かめる。
 * npm ci は落とした tarball を lockfile の integrity と比べるだけで、resolved がどこを指すかは見ない。
 * npm audit signatures はレジストリの署名を確かめるだけで、lockfile とは比べない。レジストリの同じ名前・版の中身は
 * 差し替えられないので、URL が決まった形なら、integrity の一致で中身が決まる
 */
export function lockfileProblems(lock: unknown): string[] {
  const packages = isRecord(lock) ? lock["packages"] : undefined;
  if (!isRecord(packages)) {
    return ["package-lock.json に packages がありません。npm install で lockfile を作り直してください"];
  }
  return Object.entries(packages).flatMap(([path, entry]) => {
    // "" はこのリポジトリ自身
    if (path === "") return [];
    if (!isRecord(entry)) return [`${path}: 形が違います`];
    // inBundle（親の tarball に入っている）の印でも飛ばさない。印は lockfile の中の自己申告で、直下の項目に書いても
    // npm は resolved から取るため。本当に親の tarball に入っているもの（resolved が無い）は、使っていないので止まる
    return packageProblems(path, entry);
  });
}

/** 依存のファイル（kit.config.json の dependencyFiles）ごとの SHA-256 */
export type InstallHashes = Record<string, string>;

/**
 * npm ci が要るか。入れてある依存（前に入れたときの依存のファイルの SHA-256。kit/npm-install.mjs が node_modules/ に
 * 控える）が今のものと違うとき、控えが無いとき、npm 自身の検査（npm ls --all）が失敗したときに入れ直す。
 * ブランチの差分では、main から取り込んだ依存の更新や、ほかのブランチで入れた node_modules が残っていることが分からない。
 * package.json だけを変えて lockfile を更新し忘れたときは、npm ci が「合っていない」で止めるので、マージの前に分かる
 */
export function needsCleanInstall(s: { current: InstallHashes; installed: InstallHashes | null; treeOk: boolean }) {
  if (!s.treeOk || s.installed === null) return true;
  const installed = s.installed;
  const files = new Set([...Object.keys(s.current), ...Object.keys(installed)]);
  return [...files].some((f) => s.current[f] !== installed[f]);
}

/** npm の動かし方（kit/npm-install.mjs は本物の npm を動かす） */
export type Npm = {
  /** 引数で動かし、成功したか（出力はそのまま画面に出す） */
  run: (args: string[]) => boolean;
  /** 引数で動かし、標準出力を返す（失敗したら null） */
  read: (args: string[]) => string | null;
};

/**
 * npm rebuild が --strict-allow-scripts を守ると確かめた、最も古い npm の版（2026-12-13 に、手元の 11.16.0・11.19.1・
 * 11.21.3 の lib/commands/rebuild.js で確かめた。10.8.2 は持たない。#155）
 */
const STRICT_ALLOW_SCRIPTS_SINCE = { major: 11, minor: 16, patch: 0 };

/** npm --version の出力が STRICT_ALLOW_SCRIPTS_SINCE 以上か。数字 3 つの形でなければ（読めなければ）false */
function strictAllowScriptsSupported(version: string): boolean {
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(version);
  if (!m) return false;
  const [major, minor, patch] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const since = STRICT_ALLOW_SCRIPTS_SINCE;
  if (major !== since.major) return major > since.major;
  if (minor !== since.minor) return minor > since.minor;
  return patch >= since.patch;
}

/**
 * lockfile のとおりに入れ直す。失敗したら止める理由を返す（入れ終えたら null）。
 * パッケージのコード（インストール時のスクリプト）を動かす前にレジストリの署名を確かめるため、スクリプトを止めて npm ci し、
 * npm audit signatures の後に、package.json の allowScripts で許したパッケージのスクリプトだけを npm rebuild で動かす。
 * allowScripts は npm の既定では助言だけ（載っていないパッケージのスクリプトも動き、一覧が出るだけ）なので、
 * --strict-allow-scripts で、載っていない（許すとも断るとも書いていない）パッケージがスクリプトを持てば、どのスクリプトも
 * 動かさずに止める（false で断ったパッケージは止めずに飛ばす）。npm は知らない引数を警告だけで無視し、すべてのスクリプトを
 * 動かすので、npm の版がこの引数を守るものかを先に確かめ、古ければ何も入れずに止める（設定の値は、知らない npm でも
 * .npmrc に書いてあれば返るので使わない）
 */
export function cleanInstall(npm: Npm): string | null {
  const version = npm.read(["--version"])?.trim() ?? "";
  if (!strictAllowScriptsSupported(version)) {
    const { major, minor, patch } = STRICT_ALLOW_SCRIPTS_SINCE;
    const since = `${major}.${minor}.${patch}`;
    return (
      `この npm（${version || "版を読めません"}）は、package.json の allowScripts に載っていないパッケージのインストール時の` +
      `スクリプトを止められない版です。入れずに止めます。npm を ${since} 以上に上げてください（Node の新しい版に入っているもの）。`
    );
  }
  if (!npm.run(["ci", "--ignore-scripts"])) {
    return "npm ci が失敗しました。package-lock.json が package.json と合っているか確かめてください。";
  }
  if (!npm.run(["audit", "signatures"])) {
    return "npm audit signatures が失敗しました。署名の合わないパッケージは使わないでください（人に判断を求める）。";
  }
  if (!npm.run(["rebuild", "--strict-allow-scripts"])) {
    return (
      "npm rebuild（インストール時のスクリプト）が失敗しました。package.json の allowScripts に載っていないパッケージが" +
      "スクリプトを持つと、どのスクリプトも動かさずに止まります（出力の一覧）。許すか断るかは人に判断を求めてください" +
      "（allowScripts の編集は依存のファイルの変更）。ほかの失敗なら、出力を確かめてください。"
    );
  }
  return null;
}

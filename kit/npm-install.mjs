// npm の依存を入れる（kit.config.json の commands.install。kit/verify.mjs が確かめの前に呼ぶ）。判定は kit/npm.ts。
// 1. package-lock.json のすべてのパッケージが、レジストリの決まった URL と sha512 の integrity を持つことを確かめる
// 2. 入れてある依存が今の依存のファイル（kit.config.json の dependencyFiles）のものと違うとき（前に入れたときの SHA-256 を
//    node_modules/ に控えて比べる）と、npm ls --all が失敗したときに入れ直す。パッケージのコードを動かす前に署名を
//    確かめるため、スクリプトを止めて npm ci し、npm audit signatures の後に、package.json の allowScripts で許した
//    パッケージのスクリプトだけを npm rebuild で動かす。載っていない（許すとも断るとも書いていない）パッケージがスクリプトを
//    持てば、どれも動かさずに止まる。npm がこの決まり（--strict-allow-scripts）を守る版でなければ、入れずに止まる
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { loadConfig } from "./load-config.mjs";
import { cleanInstall, lockfileProblems, needsCleanInstall } from "./npm.ts";

const isWin = process.platform === "win32";
/** 前に入れたときの依存のファイルの SHA-256 の控え（npm ci で node_modules を作り直すと消える） */
const INSTALLED = "node_modules/.verify-install.json";
/** npm を実行し、出力をそのまま画面に出す。Windows の npm は .cmd なのでシェルを通す（引数は固定の文字列だけ） */
const npm = (...args) => spawnSync("npm", args, { stdio: "inherit", shell: isWin }).status === 0;
const stop = (message) => {
  console.error(`\n${message}`);
  process.exit(1);
};
const config = loadConfig();

const lockProblems = lockfileProblems(JSON.parse(readFileSync("package-lock.json", "utf8")));
if (lockProblems.length) {
  stop(
    `package-lock.json に、レジストリの決まった形でないパッケージがあります。入れずに止めます（人に判断を求める）。\n${lockProblems.map((p) => `- ${p}`).join("\n")}`,
  );
}

const sha256 = (file) => createHash("sha256").update(readFileSync(file)).digest("hex");
const current = Object.fromEntries(config.dependencyFiles.map((f) => [f, sha256(f)]));
/** 控えを読む。無いか、形が違えば null（入れ直す） */
const readInstalled = () => {
  try {
    const v = JSON.parse(readFileSync(INSTALLED, "utf8"));
    const ok = v && typeof v === "object" && !Array.isArray(v) && Object.values(v).every((x) => typeof x === "string");
    return ok ? v : null;
  } catch {
    return null;
  }
};
// npm 自身の検査。node_modules が package.json・package-lock.json と合わない（足りない・余分・版が違う）と失敗する
const treeOk = spawnSync("npm", ["ls", "--all"], { stdio: "ignore", shell: isWin }).status === 0;
if (!needsCleanInstall({ current, installed: existsSync(INSTALLED) ? readInstalled() : null, treeOk })) process.exit(0);

console.log("入れてある依存が依存のファイルと合わない（か、まだ控えが無い）ので、npm ci で入れ直します。");
/** npm を実行し、標準出力を返す（失敗したら null。エラーの出力はそのまま画面に出す） */
const read = (args) => {
  const r = spawnSync("npm", args, { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"], shell: isWin });
  return r.status === 0 ? r.stdout : null;
};
const problem = cleanInstall({ run: (args) => npm(...args), read });
if (problem) stop(problem);
writeFileSync(INSTALLED, `${JSON.stringify(current)}\n`);

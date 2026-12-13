// 開発の仕組みを、ほかのプロジェクトへ書き出す。持ち出すファイルは kit/manifest.json（中核と、言語ごとのプリセット）。判定は
// kit/export.ts。
// 使い方: node kit/export.mjs <コピー先> [--preset <名前>]...          … 書き出す
//         node kit/export.mjs <コピー先> [--preset <名前>]... --diff   … コピー先のファイルと今の中核（とプリセット）の違いを出す
// - 中核の一覧（ディレクトリは、その下の git が扱うファイル）から、プリセットに書いたファイルを除いたものと、選んだプリセットの
//   ファイルを写す。Issue のテンプレートの projects は、コピー先の kit.config.json の Project にする（無ければ消す）
// - コピー先に無いときだけ、manifest の create のファイル（.claude/settings.json、kit.config.json のひな形など）と、写した元の
//   コミット（.kit-version）を書く
// - コピー先にすでにあるファイルは上書きせず、その一覧を出す（違いは --diff で見て、取り込むかを決める）
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseKitConfig } from "./config.ts";
import {
  createdFiles,
  exportedFiles,
  issueTemplateProject,
  lineDiff,
  missingSettings,
  parseManifest,
} from "./export.ts";

const stop = (message) => {
  console.error(message);
  process.exit(1);
};
const USAGE = "使い方: node kit/export.mjs <コピー先> [--preset <名前>]... [--diff]";

const args = process.argv.slice(2);
const presets = [];
let dest;
let showDiff = false;
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--diff") showDiff = true;
  else if (args[i] === "--preset" && args[i + 1]) presets.push(args[++i]);
  else if (!args[i].startsWith("-") && dest === undefined) dest = resolve(args[i]);
  else stop(USAGE);
}
if (dest === undefined) stop(USAGE);
if (!existsSync(dest) || !statSync(dest).isDirectory()) stop(`コピー先のディレクトリ（${dest}）がありません。`);

// 元はこのファイルのあるリポジトリ（どこから実行しても同じものを写す）
const root = execFileSync("git", ["rev-parse", "--show-toplevel"], {
  cwd: dirname(fileURLToPath(import.meta.url)),
  encoding: "utf8",
}).trim();
const git = (...a) => execFileSync("git", a, { cwd: root, encoding: "utf8" });
const parsed = parseManifest(JSON.parse(readFileSync(join(root, "kit/manifest.json"), "utf8")));
if ("problems" in parsed) stop(`kit/manifest.json の次の項目の形が違います: ${parsed.problems.join("、")}`);
const { manifest } = parsed;
const unknown = presets.filter((name) => !(name in manifest.presets));
if (unknown.length) {
  const names = Object.entries(manifest.presets).map(([name, p]) => `${name}（${p.description}）`);
  stop(`プリセット ${unknown.join("、")} はありません。あるのは ${names.join("、")} です。`);
}

// git が扱うファイル（まだ足していないものを含む。.gitignore で外したもの、消したものは除く）
const listed = git("ls-files", "-z", "--cached", "--others", "--exclude-standard")
  .split("\0")
  .filter((f) => f && existsSync(join(root, f)));
const files = exportedFiles(manifest, presets, listed);

/** コピー先の kit.config.json の Project（読めない・ひな形のままなら null） */
const destProject = (() => {
  try {
    const project = JSON.parse(readFileSync(join(dest, "kit.config.json"), "utf8")).project;
    return typeof project?.owner === "string" && project.owner && Number.isInteger(project.number) && project.number > 0
      ? { owner: project.owner, number: project.number }
      : null;
  } catch {
    return null;
  }
})();
/** file を書き出すときの中身 */
const content = (file) => {
  const text = readFileSync(join(root, file));
  return /^\.github\/ISSUE_TEMPLATE\/.*\.ya?ml$/.test(file)
    ? Buffer.from(issueTemplateProject(text.toString("utf8"), destProject))
    : text;
};
const created = Object.entries(createdFiles(manifest, presets)).map(([path, source]) => [
  path,
  Buffer.from(
    typeof source === "string" ? readFileSync(join(root, source), "utf8") : `${JSON.stringify(source, null, 2)}\n`,
  ),
]);
const target = (file) => join(dest, ...file.split("/"));

if (showDiff) {
  let same = 0;
  for (const file of files) {
    const expected = content(file);
    if (!existsSync(target(file))) {
      console.log(`無い: ${file}`);
      continue;
    }
    const actual = readFileSync(target(file));
    if (actual.equals(expected)) {
      same++;
      continue;
    }
    console.log(`\n違う: ${file}（-: コピー先にだけある行、+: 元にだけある行）`);
    process.stdout.write(lineDiff(actual.toString("utf8"), expected.toString("utf8")));
  }
  // .claude/settings.json はコピー先のものなので、中身ではなく、中核の規則が足りているかを比べる
  const settings = target(".claude/settings.json");
  if (existsSync(settings)) {
    const core = JSON.parse(readFileSync(join(root, "kit/settings.core.json"), "utf8"));
    let actual = null;
    try {
      actual = JSON.parse(readFileSync(settings, "utf8"));
    } catch {}
    const missing = missingSettings(core, actual);
    if (missing.length) {
      console.log("\n.claude/settings.json に、kit/settings.core.json の次の規則がありません:");
      for (const rule of missing) console.log(`  ${rule}`);
    }
  } else console.log("無い: .claude/settings.json");
  const version = existsSync(target(".kit-version")) ? readFileSync(target(".kit-version"), "utf8").trim() : "無い";
  console.log(
    `\n同じファイル ${same} 件。コピー先の .kit-version: ${version}、今の元: ${git("rev-parse", "HEAD").trim()}`,
  );
  process.exit(0);
}

const dirty = git("status", "--porcelain", "--", ...files).trim() !== "";
const version = Buffer.from(`${git("rev-parse", "HEAD").trim()}${dirty ? "-dirty" : ""}\n`);
const written = [];
const kept = [];
/** コピー先に無ければ書く。あれば、中身が違うときだけ kept に足す */
const put = (file, data, mode) => {
  const path = target(file);
  if (existsSync(path)) {
    if (!readFileSync(path).equals(data)) kept.push(file);
    return;
  }
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, data);
  if (mode & 0o111) chmodSync(path, 0o755);
  written.push(file);
};
for (const file of files) put(file, content(file), statSync(join(root, file)).mode);
for (const [file, data] of created) put(file, data, 0);
put(".kit-version", version, 0);

console.log(`${dest} に ${written.length} 件のファイルを書きました（プリセット: ${presets.join("、") || "なし"}）。`);
if (kept.length) {
  console.log("すでにあって中身が違うので、上書きしなかったファイル（違いは --diff で見られます）:");
  for (const file of kept) console.log(`  ${file}`);
}
if (written.includes("kit.config.json")) {
  const check = parseKitConfig(JSON.parse(readFileSync(target("kit.config.json"), "utf8")));
  if ("problems" in check) console.log(`kit.config.json の埋める項目: ${check.problems.join("、")}`);
}
console.log(
  "次に、docs/dev-process.md の「ほかのプロジェクトへ書き出す」のとおり、コピー先で kit.config.json を埋め、git のフックを有効にしてください。",
);

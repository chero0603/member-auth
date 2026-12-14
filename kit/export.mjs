// 開発の仕組みを、ほかのプロジェクトへ書き出す。持ち出すファイルは kit/manifest.json（中核と、言語ごとのプリセット）。判定は
// kit/export.ts。
// 使い方: node kit/export.mjs <コピー先> [--preset <名前>]...                  … 書き出す
//         node kit/export.mjs <コピー先> --update [--preset <名前>... | --no-preset] … 書き出した先を今の版に上げる
//         node kit/export.mjs <コピー先> [--preset <名前>]... --diff           … コピー先のファイルと今の中核（とプリセット）の違い
// - 中核の一覧（ディレクトリは、その下の git が扱うファイル）から、プリセットに書いたファイルを除いたものと、選んだプリセットの
//   ファイルを写す。Issue のテンプレートの projects は、コピー先の kit.config.json の Project にする（無ければ消す）
// - コピー先に無いときだけ、manifest の create のファイル（kit.config.json のひな形など）と、写した元のコミット・選んだ
//   プリセット・元のリポジトリの名前（.kit-version）を書く。.claude/settings.json（中核と選んだプリセットの settings の規則を
//   足し合わせたもの）は、無ければ書き、あれば足りない規則だけを足す（既存の規則は残す）
// - 元のリポジトリの名前（owner/名前）は、元の git の origin の URL から読む。コピー先の審査（kit/review-input.mjs）が、元の版と
//   同じファイルを見分けるのに使う。読めなければ、記録せずに（--update では前の記録を残して）知らせる
// - 書き出すときは、コピー先にすでにあるファイル（シンボリックリンクを含む）は上書きせず、その一覧を出す（違いは --diff）
// - --update は、.kit-version に記録したプリセットを使う（--preset・--no-preset を付けて記録と違えば止まる。記録の無い古い形の
//   .kit-version では、どちらかを付けないと止まる）。.kit-version の版のときのまま（手元で変えていない）のファイルを今の版で
//   上書きし、今の版で増えたファイルを写し、.kit-version を今のコミットにする。書けなかったファイルは、コピー先の中身の版と
//   いっしょに .kit-version に残し（途中で止まったときも。次の --update で、その版と比べて写し直す）、1 で終える。手元で
//   変えたファイルは上書きせず、.kit-version の版からの違いと今の版との違いを出して 1 で終える。今の版で無くなったファイルは
//   消さずに一覧を出す。.claude/settings.json がシンボリックリンクなどで、足りない規則を足せなければ、その規則を出して 1 で
//   終える
// - 秘密の値を書くことのあるファイル（.npmrc）は、--diff でも --update でも、違いの行を出さずに、違うことだけを知らせる
// - シンボリックリンクをたどるとコピー先の外になる場所には書かない
import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isRecord, parseKitConfig } from "./config.ts";
import {
  addSettings,
  createdFiles,
  exportedFiles,
  formatKitVersion,
  issueTemplateProject,
  lineDiff,
  mergeSettings,
  missingSettings,
  parseKitVersion,
  parseManifest,
  repoFromUrl,
  settingsFiles,
} from "./export.ts";

const stop = (message) => {
  console.error(message);
  process.exit(1);
};
const USAGE =
  "使い方: node kit/export.mjs <コピー先> [--preset <名前>]... [--diff] / node kit/export.mjs <コピー先> --update [--preset <名前>... | --no-preset]";

const args = process.argv.slice(2);
const presets = [];
let dest;
let showDiff = false;
let update = false;
let noPreset = false;
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--diff") showDiff = true;
  else if (args[i] === "--update") update = true;
  else if (args[i] === "--no-preset") noPreset = true;
  else if (args[i] === "--preset" && args[i + 1]) presets.push(args[++i]);
  else if (!args[i].startsWith("-") && dest === undefined) dest = resolve(args[i]);
  else stop(USAGE);
}
if (dest === undefined || (showDiff && update) || (noPreset && (presets.length || !update))) stop(USAGE);
if (!existsSync(dest) || !statSync(dest).isDirectory()) stop(`コピー先のディレクトリ（${dest}）がありません。`);

/** コピー先の .kit-version（無いか、ふつうのファイルでなければ undefined。1 行目がコミットの形でなければ null） */
const kitVersion = (() => {
  const path = join(dest, ".kit-version");
  return lstatSync(path, { throwIfNoEntry: false })?.isFile() ? parseKitVersion(readFileSync(path, "utf8")) : undefined;
})();
if (update) {
  if (kitVersion === undefined) {
    stop(
      "--update は、書き出した先（.kit-version があるコピー先）で使います。初めて入れるときは --update を付けません。",
    );
  }
  if (kitVersion === null) stop("コピー先の .kit-version の 1 行目が、コミットの形ではありません。");
  const recorded = kitVersion.presets;
  const names = (list) => list.join("、") || "なし";
  if (recorded === null && !presets.length && !noPreset) {
    stop(
      "コピー先の .kit-version に、書き出したときのプリセットの記録がありません（古い形）。書き出したときと同じ --preset <名前> を付けるか、プリセットを使っていなければ --no-preset を付けて実行してください（実行すると記録します）。",
    );
  }
  const given = [...new Set(presets)];
  const sameNames = (a, b) => a.length === new Set(b).size && a.every((name) => b.includes(name));
  if (recorded !== null && (presets.length || noPreset) && !sameNames(given, recorded)) {
    stop(
      `コピー先の .kit-version に記録したプリセット（${names(recorded)}）と、指定したプリセット（${names(given)}）が違います。--preset と --no-preset を付けなければ、記録したプリセットを使います（プリセットを変えるときは、.kit-version の presets: の行を直してから実行してください）。`,
    );
  }
  if (recorded !== null && !presets.length) presets.push(...recorded);
}

// 元はこのファイルのあるリポジトリ（どこから実行しても同じものを写す）
const root = execFileSync("git", ["rev-parse", "--show-toplevel"], {
  cwd: dirname(fileURLToPath(import.meta.url)),
  encoding: "utf8",
}).trim();
const git = (...a) => execFileSync("git", a, { cwd: root, encoding: "utf8" });
/** 元のリポジトリの、あるコミットのファイルの中身（無ければ null。既定の上限 1 MiB では大きなファイルを読めないので広げる） */
const show = (commit, file) => {
  const r = spawnSync("git", ["show", `${commit}:${file}`], { cwd: root, maxBuffer: 1024 * 1024 * 1024 });
  return r.status === 0 ? r.stdout : null;
};
const readManifest = (text, where) => {
  const parsed = parseManifest(JSON.parse(text));
  if ("problems" in parsed) stop(`${where} の次の項目の形が違います: ${parsed.problems.join("、")}`);
  return parsed.manifest;
};
const manifest = readManifest(readFileSync(join(root, "kit/manifest.json"), "utf8"), "kit/manifest.json");
// 名前は .kit-version（コピー先）からも来るので、オブジェクトが継承する名前（constructor など）をプリセットと見なさない
const unknown = presets.filter((name) => !Object.hasOwn(manifest.presets, name));
if (unknown.length) {
  const names = Object.entries(manifest.presets).map(([name, p]) => `${name}（${p.description}）`);
  stop(`プリセット ${unknown.join("、")} はありません。あるのは ${names.join("、")} です。`);
}

// git が扱うファイル（まだ足していないものを含む。.gitignore で外したもの、消したものは除く）
const listed = git("ls-files", "-z", "--cached", "--others", "--exclude-standard")
  .split("\0")
  .filter((f) => f && existsSync(join(root, f)));
const files = exportedFiles(manifest, presets, listed);
const target = (file) => join(dest, ...file.split("/"));
const found = (file) => lstatSync(target(file), { throwIfNoEntry: false });

/** コピー先の kit.config.json の Project（読めない・ひな形のまま・owner が GitHub の名前の形でなければ null） */
const destProject = (() => {
  try {
    const project = JSON.parse(readFileSync(join(dest, "kit.config.json"), "utf8")).project;
    // owner は Issue のテンプレート（YAML）に入れるので、GitHub のユーザー・organization の名前に使える文字だけを許す
    return /^[A-Za-z0-9-]+$/.test(project?.owner ?? "") && Number.isInteger(project.number) && project.number > 0
      ? { owner: project.owner, number: project.number }
      : null;
  } catch {
    return null;
  }
})();
const isIssueTemplate = (file) => /^\.github\/ISSUE_TEMPLATE\/.*\.ya?ml$/.test(file);
/** 元の中身 text の file を、Project が project のコピー先へ書き出すときの中身 */
const exported = (file, text, project = destProject) =>
  isIssueTemplate(file) ? Buffer.from(issueTemplateProject(text.toString("utf8"), project)) : text;
/** file を今の版で書き出すときの中身 */
const content = (file) => exported(file, readFileSync(join(root, file)));
/** 中核と選んだプリセットの、権限とフックの規則（コピー先の .claude/settings.json） */
const settings = mergeSettings(
  settingsFiles(manifest, presets).map((file) => JSON.parse(readFileSync(join(root, file), "utf8"))),
);
const asJson = (value) => Buffer.from(`${JSON.stringify(value, null, 2)}\n`);
const created = Object.entries(createdFiles(manifest, presets)).map(([path, source]) => [
  path,
  typeof source === "string" ? readFileSync(join(root, source)) : asJson(source),
]);

/**
 * 秘密の値（認証のトークンなど）を書くことのあるファイルか。コピー先の中身の違いを出すと、その値が画面と、そこで動く
 * Claude Code の会話に出るので、違いの代わりに SECRET_NOTE を出す
 */
const mayHoldSecret = (file) => [".npmrc"].includes(file.split("/").at(-1) ?? "");
const SECRET_NOTE = "  秘密の値（認証のトークンなど）を含みうるので、違いは出しません。コピー先で確かめてください。";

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
    if (mayHoldSecret(file)) {
      console.log(`\n違う: ${file}\n${SECRET_NOTE}`);
      continue;
    }
    console.log(`\n違う: ${file}（-: コピー先にだけある行、+: 元にだけある行）`);
    process.stdout.write(lineDiff(actual.toString("utf8"), expected.toString("utf8")));
  }
  // .claude/settings.json はコピー先のものなので、中身ではなく、中核（と選んだプリセット）の規則が足りているかを比べる
  const destSettings = target(".claude/settings.json");
  if (existsSync(destSettings)) {
    let actual = null;
    try {
      actual = JSON.parse(readFileSync(destSettings, "utf8"));
    } catch {}
    const missing = missingSettings(settings, actual);
    if (missing.length) {
      console.log(`\n.claude/settings.json に、${settingsFiles(manifest, presets).join("・")} の次の規則がありません:`);
      for (const rule of missing) console.log(`  ${rule}`);
    }
  } else console.log("無い: .claude/settings.json");
  const recordedPresets = kitVersion?.presets === null ? "記録なし" : kitVersion?.presets.join("、") || "なし";
  const version = kitVersion ? `${kitVersion.version}（プリセット: ${recordedPresets}）` : "無いか読めない";
  console.log(
    `\n同じファイル ${same} 件。コピー先の .kit-version: ${version}、今の元: ${git("rev-parse", "HEAD").trim()}`,
  );
  process.exit(0);
}

/** commit（.kit-version に書いてあるもの）の版で、選んだプリセットで書き出したファイル */
const exportedAt = (commit) => {
  if (spawnSync("git", ["cat-file", "-e", `${commit}^{commit}`], { cwd: root }).status !== 0) {
    stop(
      `元のリポジトリに、.kit-version のコミット（${commit}）がありません。git fetch で取ってから実行してください。`,
    );
  }
  const old = show(commit, "kit/manifest.json");
  if (!old) stop(`.kit-version のコミット（${commit}）に kit/manifest.json がありません。`);
  const tree = git("ls-tree", "-r", "-z", "--name-only", commit).split("\0").filter(Boolean);
  const then = readManifest(old.toString("utf8"), `${commit} の kit/manifest.json`);
  return new Set(exportedFiles(then, presets, tree));
};
/**
 * --update のときの、コピー先の .kit-version の版。filesAt は、書いてあるコミットごとの、その版で書き出したファイル、files は、
 * コピー先に書き出してあるはずのファイル
 */
const base = (() => {
  if (!update || !kitVersion) return null;
  // 書き出した元に未コミットの変更があったときは -dirty が付く（そのファイルは、手元で変えたものとして扱われることがある）
  const { version: text, commit, unwritten } = kitVersion;
  const filesAt = new Map([...new Set([commit, ...unwritten.values()])].map((at) => [at, exportedAt(at)]));
  return { text, commit, unwritten, filesAt, files: new Set([...filesAt.get(commit), ...unwritten.keys()]) };
})();
/** file を commit の版で書き出したときの中身（その版で書き出していなければ null） */
const contentAt = (commit, file) => (base.filesAt.get(commit).has(file) ? show(commit, file) : null);
/** Issue のテンプレートの projects の行が、書き出しが書く形（無いか、Project を 1 つだけ入れたもの）か */
const generatedProjects = (text) => {
  const line = /^projects:.*$/m.exec(text.toString("utf8"))?.[0];
  return line === undefined || /^projects: \["[A-Za-z0-9-]+\/[1-9][0-9]*"\]$/.test(line);
};
/**
 * file のコピー先の中身 actual が、commit の版で書き出したときのままか。Issue のテンプレートの projects の行は、
 * コピー先の kit.config.json の Project から作る（書き出した後で埋めたり変えたりする）ので、書き出しが書く形なら比べるときに
 * 外す（Project を足したなど、その形でなければ手元の変更）
 */
const unchangedSince = (commit, file, actual) => {
  const old = contentAt(commit, file);
  if (old === null || (isIssueTemplate(file) && !generatedProjects(actual))) return false;
  return exported(file, old, null).equals(exported(file, actual, null));
};
/**
 * file のコピー先の中身の元の版（コミット）。前の --update で書けなかったと記録したファイルは、記録した版。ただし、その
 * --update が途中で止まり、file を書いた後だったら（記録は書き始める前にする）、中身のとおり .kit-version の 1 行目の版
 */
const baseOf = (file) => {
  const recorded = base.unwritten.get(file);
  if (recorded === undefined || !found(file)?.isFile()) return recorded ?? base.commit;
  return unchangedSince(base.commit, file, readFileSync(target(file))) ? base.commit : recorded;
};

const dirty = git("status", "--porcelain", "--", ...files).trim() !== "";
const version = `${git("rev-parse", "HEAD").trim()}${dirty ? "-dirty" : ""}`;
/** 元のリポジトリの「owner/名前」。origin の URL から読めなければ、コピー先の前の記録（どちらも無ければ null） */
const source =
  repoFromUrl(spawnSync("git", ["remote", "get-url", "origin"], { cwd: root, encoding: "utf8" }).stdout) ??
  kitVersion?.source ??
  null;
const written = [];
const updated = [];
const kept = [];
const changed = [];
const outside = [];
const realDest = realpathSync(dest);
/** path（実在するもの）が、リンクをたどってもコピー先の中にあるか */
const inDest = (path) => {
  const rel = relative(realDest, realpathSync(path));
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
};
/** file の親のディレクトリを作る。リンクをたどるとコピー先の外になるなら作らずに false */
const makeParent = (file) => {
  const parent = dirname(target(file));
  let existing = parent;
  while (!existsSync(existing)) existing = dirname(existing);
  if (!inDest(existing)) return false;
  try {
    mkdirSync(parent, { recursive: true });
  } catch {
    // 途中に壊れたリンクなどがあって作れない
    return false;
  }
  return inDest(parent);
};
const fileMode = (mode) => (mode & 0o111 ? 0o755 : 0o644);
/**
 * 置き換えるときのアクセス権。今のファイルのものを引き継ぎ（持ち主だけが読める設定を、ほかの人も読める形にしない）、
 * 実行できるかだけを元（mode）に合わせる（読める人が実行できる）
 */
const keptMode = (current, mode) => {
  const readWrite = current & 0o666;
  return mode & 0o111 ? readWrite | ((readWrite & 0o444) >> 2) : readWrite;
};
/** コピー先に無い file を書く。'wx' で開くので、確かめた後に置かれたファイルやリンクも上書きしない */
const create = (file, data, mode) => {
  if (!makeParent(file)) {
    outside.push(file);
    return;
  }
  try {
    writeFileSync(target(file), data, { flag: "wx", mode: fileMode(mode) });
    written.push(file);
  } catch {
    kept.push(file);
  }
};
/**
 * コピー先にある file（リンクでないファイル）を data で置き換える。別の名前で書いてから名前を変えるので、確かめた後に
 * リンクに替わっても、リンクの先には書かない
 */
const replace = (file, data, mode) => {
  const path = target(file);
  if (!inDest(dirname(path))) {
    outside.push(file);
    return false;
  }
  const temp = `${path}.kit-export-${process.pid}`;
  const current = lstatSync(path, { throwIfNoEntry: false });
  const perm = current ? keptMode(current.mode, mode) : fileMode(mode);
  try {
    writeFileSync(temp, data, { flag: "wx", mode: perm });
    // 作るときのアクセス権は umask で狭まるので、置き換える前に合わせる
    chmodSync(temp, perm);
    renameSync(temp, path);
    return true;
  } catch (error) {
    // 同じ名前がすでにあって開けなかった（EEXIST）とき以外は、作りかけの一時ファイルを残さない
    if (error?.code !== "EEXIST") rmSync(temp, { force: true });
    kept.push(file);
    return false;
  }
};

/**
 * .kit-version の中身。写した元のコミットと選んだプリセット、元のリポジトリ、今の版を書けていないファイル（unwritten）とその
 * 中身の元の版
 */
const record = (unwritten) =>
  formatKitVersion(version, [...new Set(presets)], new Map(unwritten.map((file) => [file, baseOf(file)])), source);
// --update は、書き始める前に、どのファイルもまだ書けていないと記録し、終わりに、書けなかったものだけにする。途中で止まっても
// （ディスクの空きが無いなど）、次の --update が、ファイルごとに元の版と比べられる。記録できなければ、何も変えずに止まる
if (update && !replace(".kit-version", Buffer.from(record([...new Set([...base.files, ...files])])), 0))
  stop("コピー先の .kit-version を書けないので、何も変えずに止まります。書けるようにしてから実行してください。");

for (const file of files) {
  const data = content(file);
  const mode = statSync(join(root, file)).mode;
  const at = found(file);
  const actual = at?.isFile() ? readFileSync(target(file)) : null;
  if (!at) create(file, data, mode);
  else if (actual?.equals(data)) continue;
  else if (!update) kept.push(file);
  else if (actual && unchangedSince(baseOf(file), file, actual)) {
    if (replace(file, data, mode)) updated.push(file);
  } else changed.push(file);
}
// kit.config.json などはコピー先のものなので、無いときだけ書く（--update では、あれば知らせない）
for (const [file, data] of created) {
  if (!found(file)) create(file, data, 0);
  else if (!update && !(found(file).isFile() && readFileSync(target(file)).equals(data))) kept.push(file);
}

// .claude/settings.json は、無ければ書き、あれば足りない規則だけを足す（シンボリックリンクなら触らない）
let added = [];
let conflicting = [];
let unreadableSettings = false;
const settingsAt = found(".claude/settings.json");
/** シンボリックリンクなので足していない規則（リンクの先に揃っていれば空） */
let linkedMissing = [];
if (!settingsAt) create(".claude/settings.json", asJson(settings), 0);
else {
  let current = null;
  try {
    current = JSON.parse(readFileSync(target(".claude/settings.json"), "utf8"));
  } catch {}
  if (!settingsAt.isFile()) linkedMissing = missingSettings(settings, current);
  else if (!isRecord(current)) unreadableSettings = true;
  else {
    const merged = addSettings(current, settings);
    conflicting = missingSettings(settings, merged);
    added = missingSettings(settings, current).filter((rule) => !conflicting.includes(rule));
    if (added.length && !replace(".claude/settings.json", asJson(merged), 0)) added = [];
  }
}

const removed = update ? [...base.files].filter((file) => !files.includes(file) && found(file)) : [];
if (update) {
  const unwritten = [...kept, ...outside].filter((file) => files.includes(file));
  replace(".kit-version", Buffer.from(record(unwritten)), 0);
} else {
  const versionAt = found(".kit-version");
  if (!versionAt) create(".kit-version", Buffer.from(record([])), 0);
  else if (!versionAt.isFile() || readFileSync(target(".kit-version"), "utf8") !== record([])) {
    kept.push(".kit-version");
  }
}

/** 見出しと、1 行ずつ字下げした一覧を出す（一覧が空なら出さない） */
const report = (title, list) => {
  if (!list.length) return;
  console.log(title);
  for (const item of list) console.log(`  ${item}`);
};
/**
 * a から b への違いを出す。違いは行の数の積に比例する時間とメモリで求めるので、大きなファイルでは出さない（止まって
 * 見えないように）
 */
const printDiff = (a, b) => {
  const lines = (text) => text.split("\n").length;
  if (lines(a) * lines(b) > 4_000_000)
    console.log(`  行が多いので、違いは出しません（${lines(a)} 行と ${lines(b)} 行）。`);
  else process.stdout.write(lineDiff(a, b));
};
for (const file of changed) {
  const actual = found(file)?.isFile() ? readFileSync(target(file)).toString("utf8") : null;
  console.log(`\n手元で変えたファイル: ${file}`);
  if (mayHoldSecret(file)) {
    console.log(SECRET_NOTE);
    continue;
  }
  if (actual === null) {
    console.log("  ファイルではない（シンボリックリンクなど）ので、比べていません。");
    continue;
  }
  const old = contentAt(baseOf(file), file);
  if (old) {
    console.log(`${file}: .kit-version の版からの手元の違い（-: その版にだけある行、+: コピー先にだけある行）`);
    printDiff(exported(file, old).toString("utf8"), actual);
  } else console.log("  .kit-version の版には無く、今の版で増えたファイルと同じ名前のファイルが、コピー先にあります。");
  console.log(`${file}: 今の版との違い（-: コピー先にだけある行、+: 今の版にだけある行）`);
  printDiff(actual, content(file).toString("utf8"));
}
const presetNames = presets.join("、") || "なし";
if (update) {
  const counts = `今の版で上書きしたファイル ${updated.length} 件、新しく書いたファイル ${written.length} 件。`;
  console.log(`\n${dest} を ${base.text} から ${version} に上げました（プリセット: ${presetNames}）。${counts}`);
  if (kept.length || outside.length)
    console.log("書けなかったファイル（下の一覧）があります。直してから、もう一度 --update を実行してください。");
  report(
    "手元で変えていたので、上書きしなかったファイル（違いは上のとおり。取り込むところを手で直してください）:",
    changed,
  );
  report("今の版で無くなったファイル（消していません。要らなければ消してください）:", removed);
} else {
  console.log(`${dest} に ${written.length} 件のファイルを書きました（プリセット: ${presetNames}）。`);
  report("すでにあって中身が違うので、上書きしなかったファイル（違いは --diff で見られます）:", kept);
}
if (update) report("書けなかったファイル:", kept);
report(".claude/settings.json に、中核（と選んだプリセット）の規則のうち、足りなかった次のものを足しました:", added);
report(".claude/settings.json に、既存の値と違うので変えなかった規則:", conflicting);
if (unreadableSettings)
  console.log(".claude/settings.json を JSON のオブジェクトとして読めないので、規則を足していません。");
report(
  ".claude/settings.json はシンボリックリンク（など、ふつうのファイルでないもの）なので、規則を足していません。足りない次の規則を、手で足してください:",
  linkedMissing,
);
report("シンボリックリンクをたどるとコピー先の外になるので、書かなかったファイル:", outside);
if (source === null)
  console.log(
    "元のリポジトリの名前を、元の git の origin の URL から読めないので、.kit-version に記録していません（コピー先の審査は、元の版と同じファイルも含めて全部を見ます）。",
  );
if (written.includes("kit.config.json")) {
  const check = parseKitConfig(JSON.parse(readFileSync(target("kit.config.json"), "utf8")));
  if ("problems" in check) console.log(`kit.config.json の埋める項目: ${check.problems.join("、")}`);
}
if (!update) {
  console.log(
    "次に、docs/dev-process.md の「ほかのプロジェクトへ書き出す」のとおり、コピー先で kit.config.json を埋め、git のフックを有効にしてください。",
  );
}
if (outside.length || unreadableSettings || (update && (changed.length || kept.length || linkedMissing.length)))
  process.exit(1);

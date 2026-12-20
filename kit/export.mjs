// 開発の仕組みを、ほかのプロジェクトへ書き出す。持ち出すファイルは kit/manifest.json（検査だけの中核と、GitHub の流れ・言語・任意の
// 機能のプリセット）。判定は kit/export.ts。使い方は USAGE。
// - 中核の一覧（ディレクトリは、その下の git が扱うファイル）から、プリセットに書いたファイルを除いたものと、選んだプリセットの
//   ファイルを写す。プリセットの requires に書いたプリセットを選んでいなければ止まる。Issue のテンプレートの projects は、
//   コピー先の kit.config.json の Project にする（無ければ消す）
// - コピー先に無いときだけ、manifest の create のファイル（kit.config.json・AGENTS.md のひな形など）を、中核、選んだプリセットの
//   順に重ねて書く（JSON は合わせ、ほかはファイルごと置き換える。kit/export.ts の createdFiles）。.claude/settings.json は、
//   中核と選んだプリセットの規則のうち、足りないものだけを足す（既存の規則は残す）
// - 書き出すときは、コピー先にすでにあるファイルは上書きせず、その一覧を出す（違いは --diff）
// - --update は、.kit-version に記録した版・コピー先・今の版を、ファイルごとに git merge-file で合わせる（手元の変更は残り、
//   ぶつかったところには印が付く）。合わせた後の確かめも、途中で止まったときのやり直しも、コピー先の git で行えるように、
//   コピー先に未コミットの変更が無いときだけ動く。今の版で無くなったファイルは消さずに一覧を出す。記録した版の manifest に
//   github のプリセットが無ければ（GitHub の流れが中核にあった旧版）、github を選んだものとして扱い、.kit-version に記録する
// - コピー先の kit.config.json の omit に書いたもの（移植先が承認した計画で外したファイルと、そのスクリプトを呼ぶフック）は、
//   書き出し・--update で写さず、--diff で比べない（重複を解消した設定が、もう一度の書き出しや更新で戻らないように。判定は
//   kit/export.ts の isOmitted・withoutOmitted）。omit が保護（kit/config.ts の OMIT_GUARDS）を外そうとしていれば、書き出しと --update は止まる
// - 書き出した先（.kit-version がある）へは、同じ版からだけ書き出せる（足りないものを写す）。別の版なら --diff と --update を案内して
//   止まる（版を混ぜない）。--preset を付けなければ、書き出しと --diff は .kit-version に記録したプリセットを使う。記録と違う
//   プリセットを付けた書き出しは止まる（--diff は付けたプリセットで比べる。プリセットを変えるのは --update）
// - シンボリックリンクをたどるとコピー先の外になる場所には書かない
// - 元でシンボリックリンクのもの（.claude/skills など）は、中身を写さず、同じ先を指すリンクとして書く（リポジトリの中を指すものだけ）
import { execFileSync, spawnSync } from "node:child_process";
import {
  accessSync,
  chmodSync,
  constants,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { guardsIn, isRecord, parseKitConfig } from "./config.ts";
import {
  addedReviewPaths,
  addSettings,
  createdFiles,
  exportedCodexHooks,
  exportedFiles,
  exportedProject,
  formatKitVersion,
  isOmitted,
  issueTemplateProject,
  missingRequires,
  missingSettings,
  omitOf,
  parseKitVersion,
  parseManifest,
  settingsFiles,
  withoutOmitted,
} from "./export.ts";

const stop = (message) => {
  console.error(message);
  process.exit(1);
};
const USAGE = `使い方:
  node kit/export.mjs <コピー先> [--preset <名前>]...         書き出す（プリセットを選ばなければ検査だけ。GitHub の流れは --preset github）
  node kit/export.mjs <コピー先> [--preset <名前>]... --diff  コピー先のファイルと今の版の違いを見る
  node kit/export.mjs <コピー先> --update                     書き出した先を今の版に上げる（記録したプリセットを使う）`;

const args = process.argv.slice(2);
const presets = [];
let dest;
let mode = "export";
for (let i = 0; i < args.length; i++) {
  if ((args[i] === "--diff" || args[i] === "--update") && mode === "export") mode = args[i].slice(2);
  else if (args[i] === "--preset" && args[i + 1]) presets.push(args[++i]);
  else if (!args[i].startsWith("-") && dest === undefined) dest = resolve(args[i]);
  else stop(USAGE);
}
if (dest === undefined || (mode === "update" && presets.length)) stop(USAGE);
if (!existsSync(dest) || !statSync(dest).isDirectory()) stop(`コピー先のディレクトリ（${dest}）がありません。`);

const target = (file) => join(dest, ...file.split("/"));
const found = (file) => lstatSync(target(file), { throwIfNoEntry: false });
/** コピー先の .kit-version（無ければ undefined。1 行目がコミットの形でなければ null） */
const kitVersion = found(".kit-version")?.isFile()
  ? parseKitVersion(readFileSync(target(".kit-version"), "utf8"))
  : undefined;
const destGit = (...a) => spawnSync("git", a, { cwd: dest, encoding: "utf8" });
if (mode === "update") {
  if (kitVersion === undefined)
    stop("--update は、書き出した先（.kit-version があるコピー先）で使います。初めて入れるときは付けません。");
  if (kitVersion === null) stop("コピー先の .kit-version の 1 行目が、コミットの形ではありません。");
  if (kitVersion.presets === null) {
    stop(
      "コピー先の .kit-version に、プリセットの記録がありません（古い形）。2 行目に「presets: <名前>」（使っていなければ「presets:」）を足してコミットしてから実行してください。",
    );
  }
  presets.push(...kitVersion.presets);
  const prefix = destGit("rev-parse", "--show-prefix");
  if (prefix.status !== 0 || prefix.stdout.trim())
    stop("--update のコピー先は、git のリポジトリの直下にしてください。");
  const status = destGit("status", "--porcelain");
  if (status.status !== 0) stop(`コピー先の git の状態を読めません（${status.stderr.trim()}）。`);
  if (status.stdout !== "") {
    stop(
      "コピー先に未コミットの変更があります。コミットするか片付けてから実行してください（前の --update が途中で止まったのなら、git restore と git clean で戻してから、やり直してください）。",
    );
  }
}

// 元はこのファイルのあるリポジトリ（どこから実行しても同じものを写す）
const root = execFileSync("git", ["rev-parse", "--show-toplevel"], {
  cwd: dirname(fileURLToPath(import.meta.url)),
  encoding: "utf8",
}).trim();
const git = (...a) => execFileSync("git", a, { cwd: root, encoding: "utf8" });
const head = git("rev-parse", "HEAD").trim();
if (mode !== "update" && kitVersion) {
  if (mode === "export" && kitVersion.commit !== head) {
    stop(
      `コピー先は、別の版（${kitVersion.version}）から書き出してあります。今の版との違いは --diff で見て、今の版に上げるときは --update を使ってください（版を混ぜないように、何も書かずに止まります）。`,
    );
  }
  const recorded = kitVersion.presets;
  const chosen = new Set(presets);
  if (recorded !== null && !presets.length) presets.push(...recorded);
  else if (
    mode === "export" &&
    recorded !== null &&
    (chosen.size !== new Set(recorded).size || recorded.some((n) => !chosen.has(n)))
  ) {
    stop(
      `コピー先の .kit-version のプリセット（${recorded.join("、") || "なし"}）と違います。プリセットを変えるときは、.kit-version の presets: の行を変えてコミットしてから --update を使ってください。`,
    );
  }
}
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

/** commit（.kit-version に書いてあるもの）の版の manifest */
const manifestAt = (commit) => {
  const old = show(commit, "kit/manifest.json");
  if (!old)
    stop(
      `元のリポジトリで、.kit-version のコミット（${commit}）の kit/manifest.json を読めません。git fetch で取ってから実行してください。`,
    );
  return readManifest(old.toString("utf8"), `${commit} の kit/manifest.json`);
};
const baseManifest = mode === "update" ? manifestAt(kitVersion.commit) : null;
// GitHub の流れが中核にあった旧版から上げるときは、github を選んだものとして扱う（そのファイルを、選んでいないプリセットに
// 移ったものと扱わない）
const GITHUB = "github";
if (
  baseManifest &&
  !Object.hasOwn(baseManifest.presets, GITHUB) &&
  Object.hasOwn(manifest.presets, GITHUB) &&
  !presets.includes(GITHUB)
) {
  presets.push(GITHUB);
  console.log(
    `.kit-version の版では GitHub の流れが中核にあったので、プリセット ${GITHUB} を選んだものとして扱い、.kit-version に記録します。`,
  );
}
const lacking = missingRequires(manifest, presets);
if (lacking.length) {
  stop(
    `次のプリセットは、括弧の中のプリセットと一緒に選んでください: ${lacking.join("、")}（--update なら、.kit-version の presets: の行に足してコミットしてください）。`,
  );
}

// git が扱うファイル（まだ足していないものを含む。.gitignore で外したもの、消したものは除く）
const listed = git("ls-files", "-z", "--cached", "--others", "--exclude-standard")
  .split("\0")
  .filter((f) => f && existsSync(join(root, f)));
/**
 * コピー先の kit.config.json の omit（移植先が外したもの。無ければ空）。あるのに読めなければ、外したものが分からず写し直して
 * しまうので、何も書かずに止まる
 */
const omit = (() => {
  if (!existsSync(target("kit.config.json"))) return [];
  try {
    return omitOf(JSON.parse(readFileSync(target("kit.config.json"), "utf8")));
  } catch (e) {
    return stop(
      `コピー先の kit.config.json を JSON として読めません（${e.message}）。omit で外したものが分からないので、何も書かずに止まります。直してから実行してください。`,
    );
  }
})();
const guards = guardsIn(omit);
if (guards.length && mode !== "diff") {
  stop(
    `コピー先の kit.config.json の omit が、外せない保護（kit/config.ts の OMIT_GUARDS）を外そうとしています: ${guards.join("、")}。omit から外してから実行してください（何も書かずに止まります）。`,
  );
}
const files = exportedFiles(manifest, presets, listed).filter((file) => !isOmitted(omit, file));
/** 元でシンボリックリンクのファイルと、その指す先。中身は読まず、リンクのまま写す */
const links = new Map(
  files.flatMap((file) => {
    const path = join(root, file);
    if (!lstatSync(path).isSymbolicLink()) return [];
    const to = readlinkSync(path);
    const inside = relative(root, resolve(dirname(path), to));
    if (isAbsolute(to) || inside.startsWith("..") || isAbsolute(inside))
      stop(`${file} は、リポジトリの外を指すシンボリックリンク（${to}）なので写せません。`);
    return [[file, to]];
  }),
);
/** コピー先の file が、元と同じ先を指すリンクか */
const sameLink = (file) => found(file)?.isSymbolicLink() === true && readlinkSync(target(file)) === links.get(file);
/** file が元のリンクを通る場所か（コピー先でリンクをたどって見えるものを、前の版の別のファイルと取り違えないように） */
const throughLink = (file) => [...links.keys()].some((link) => file.startsWith(`${link}/`));
/** コピー先の kit.config.json の Project（読めない・ひな形のまま・owner が GitHub の名前の形でなければ null） */
const destProject = (() => {
  try {
    const project = JSON.parse(readFileSync(target("kit.config.json"), "utf8")).project;
    // owner は Issue のテンプレート（YAML）に入れるので、GitHub のユーザー・organization の名前に使える文字だけを許す
    return /^[A-Za-z0-9-]+$/.test(project?.owner ?? "") && Number.isInteger(project.number) && project.number > 0
      ? { owner: project.owner, number: project.number }
      : null;
  } catch {
    return null;
  }
})();
const isIssueTemplate = (file) => /^\.github\/ISSUE_TEMPLATE\/.*\.ya?ml$/.test(file);
/**
 * 元の中身 data の file を、Project が project のコピー先へ書き出すときの中身。.codex/hooks.json は、中核と選んだプリセットの
 * 規則にあるフックだけにする（--update の前の版も同じにして、移植先に前からある登録を手元のものとして残す）
 */
const exported = (file, data, project = destProject) => {
  if (isIssueTemplate(file)) return Buffer.from(issueTemplateProject(data.toString("utf8"), project));
  if (file === ".codex/hooks.json") return Buffer.from(exportedCodexHooks(data.toString("utf8"), settings));
  return data;
};
/** 元のリポジトリの file の今の中身（無いか読めなければ null） */
const readSource = (file) => {
  try {
    return readFileSync(join(root, file), "utf8");
  } catch {
    return null;
  }
};
/** file を今の版で書き出すときの中身 */
const content = (file) => exported(file, readFileSync(join(root, file)));
/** 中核と選んだプリセットの、権限とフックの規則（omit で外したものを除く） */
const settings = withoutOmitted(
  settingsFiles(manifest, presets)
    .map((file) => JSON.parse(readFileSync(join(root, file), "utf8")))
    .reduce(addSettings, {}),
  omit,
);
const asJson = (value) => Buffer.from(`${JSON.stringify(value, null, 2)}\n`);
/** コピー先の .claude/settings.json（リンクは先をたどる。無いか、JSON のオブジェクトとして読めなければ null） */
const destSettings = () => {
  try {
    const value = JSON.parse(readFileSync(target(".claude/settings.json"), "utf8"));
    return isRecord(value) ? value : null;
  } catch {
    return null;
  }
};
/** 見出しと、1 行ずつ字下げした一覧を出す（一覧が空なら出さない） */
const report = (title, list) => {
  if (!list.length) return;
  console.log(title);
  for (const item of list) console.log(`  ${item}`);
};

// git に渡すファイル（前の版と今の版の中身）を置く、一時の場所
const temp = mkdtempSync(join(tmpdir(), "kit-export-"));
process.on("exit", () => rmSync(temp, { recursive: true, force: true }));
const inTemp = (name, data) => {
  const path = join(temp, name);
  writeFileSync(path, data);
  return path;
};

if (mode === "diff") {
  let same = 0;
  for (const file of files) {
    if (links.has(file)) {
      if (!found(file)) console.log(`無い: ${file}`);
      else if (sameLink(file)) same++;
      else
        console.log(`\n違う: ${file}（${links.get(file)} を指すシンボリックリンクにします。今は別のものがあります）`);
      continue;
    }
    const expected = content(file);
    if (!existsSync(target(file))) console.log(`無い: ${file}`);
    else if (readFileSync(target(file)).equals(expected)) same++;
    else if (file.split("/").at(-1) === ".npmrc") {
      // 認証のトークンを書くことがあり、違いを出すと、画面と、そこで動く Claude Code の会話に値が出る
      console.log(`\n違う: ${file}\n  秘密の値（認証のトークンなど）を含みうるので、違いは出しません。`);
    } else {
      console.log(`\n違う: ${file}（-: コピー先にだけある行、+: 元にだけある行）`);
      const now = inTemp("now", expected);
      const r = spawnSync("git", ["diff", "--no-index", "--no-color", "--no-ext-diff", "--", target(file), now], {
        encoding: "utf8",
        maxBuffer: 64 * 1024 * 1024,
      });
      // 見出し（一時の場所のパス）を除いて出す
      process.stdout.write(r.stdout.slice(Math.max(r.stdout.indexOf("\n@@") + 1, 0)));
    }
  }
  // .claude/settings.json はコピー先のものなので、中身ではなく、中核（と選んだプリセット）の規則が足りているかを比べる
  if (!found(".claude/settings.json")) console.log("無い: .claude/settings.json");
  else
    report(
      `\n.claude/settings.json に、${settingsFiles(manifest, presets).join("・")} の次の規則がありません:`,
      missingSettings(settings, destSettings()),
    );
  report("\nkit.config.json の omit で外したもの（写さず、比べません）:", omit);
  report("\nomit が外そうとしている、外せない保護（書き出しと --update は止まります）:", guards);
  const recorded = kitVersion?.presets === null ? "記録なし" : kitVersion?.presets.join("、") || "なし";
  const version = kitVersion ? `${kitVersion.version}（プリセット: ${recorded}）` : "無いか読めない";
  console.log(`\n同じファイル ${same} 件。コピー先の .kit-version: ${version}、今の元: ${head}`);
  process.exit(0);
}

const realDest = realpathSync(dest);
/** file がリンクでなく、リンクをたどってもコピー先の中で、書き込みを断られないか */
const writable = (file) => {
  if (found(file) && !found(file).isFile()) return false;
  let parent = dirname(target(file));
  while (!lstatSync(parent, { throwIfNoEntry: false })) parent = dirname(parent);
  if (!existsSync(parent) || !statSync(parent).isDirectory()) return false;
  const rel = relative(realDest, realpathSync(parent));
  if (rel.startsWith("..") || isAbsolute(rel)) return false;
  try {
    accessSync(found(file) ? target(file) : parent, constants.W_OK);
    return true;
  } catch {
    return false;
  }
};
/** コピー先に file を書く。アクセス権は、今のファイルのものを残し、実行できるかだけを from（元のファイル）に合わせる */
const write = (file, data, from) => {
  const path = target(file);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, data);
  if (from === undefined) return;
  const now = statSync(path).mode & 0o777;
  // 実行できるようにするのは、読める人だけ
  const wanted = statSync(from).mode & 0o111 ? now | ((now & 0o444) >> 2) : now & 0o666;
  if (wanted !== now) chmodSync(path, wanted);
};

/** .kit-version の版で、選んだプリセットで書き出したファイル */
const baseFiles = baseManifest
  ? exportedFiles(
      baseManifest,
      presets,
      git("ls-tree", "-r", "-z", "--name-only", kitVersion.commit).split("\0").filter(Boolean),
    ).filter((file) => !isOmitted(omit, file))
  : [];

// .claude/settings.json がリンクなら、書かずに足りない規則を挙げるので、ここでは見ない
const settingsAt = found(".claude/settings.json");
const linked = settingsAt !== undefined && !settingsAt.isFile();
// 書き出すときは、すでにあるもの（リンクを含む）には書かないので、無いものだけを見る
const touched = mode === "update" ? [...files, ".kit-version", ...(linked ? [] : [".claude/settings.json"])] : files;
// リンクにするものは、コピー先にあれば書かない（同じリンクか、別のものなら下で挙げる）ので、書けるかを見ない
const blocked = touched.filter(
  (file) => (mode === "update" || !found(file)) && !(links.has(file) && found(file)) && !writable(file),
);
if (mode === "update") {
  // git が管理していないファイル（.gitignore で外したもの）は、書き換えると git で戻せない
  const tracked = new Set(destGit("ls-files", "-z").stdout.split("\0"));
  const untracked = touched.filter((file) => found(file) && !tracked.has(file));
  report("書けないファイル（シンボリックリンクの先、書き込みを断られる場所など）:", blocked);
  report("コピー先の git が管理していないので、書き換えると戻せないファイル:", untracked);
  const misplaced = [...links.keys()].filter((file) => found(file) && !sameLink(file));
  report(
    "シンボリックリンクにする場所に、別のもの（前の版のディレクトリなど）があるファイル（中身を移して消してください）:",
    misplaced.map((file) => `${file}（${links.get(file)} を指す）`),
  );
  if (blocked.length || untracked.length || misplaced.length)
    stop("何も変えずに止まります。上のファイルを直してコミットしてから実行してください。");
}

/** 今の版の、無ければ作るファイルの中身 */
const created = Object.fromEntries(
  Object.entries(createdFiles(manifest, presets, readSource)).map(([file, text]) => {
    if (text === null) stop(`${file} のひな形を、kit/manifest.json の create から作れません。`);
    return [file, text];
  }),
);
const written = [];
const updated = [];
const kept = [];
const conflicts = [];
/** コピー先にある file に、.kit-version の版から今の版までの変更を合わせる */
const merge = (file) => {
  const actual = readFileSync(target(file));
  const now = content(file);
  // Issue のテンプレートの projects は書き出しが入れた行なので、前の版にも同じ行を入れ、手元の変更と数えない
  const project = isIssueTemplate(file) ? exportedProject(actual.toString("utf8")) : null;
  const old = baseFiles.includes(file)
    ? exported(file, show(kitVersion.commit, file), project === "edited" ? destProject : project)
    : Buffer.alloc(0);
  if (actual.equals(now)) return;
  const labels = ["コピー先", ".kit-version の版", "今の版"].flatMap((label) => ["-L", label]);
  const r = spawnSync("git", ["merge-file", "-p", ...labels, target(file), inTemp("old", old), inTemp("now", now)], {
    maxBuffer: 1024 * 1024 * 1024,
  });
  // 終了コードは、ぶつかったところの数（127 まで）。それより大きければ、合わせられなかった（テキストでないなど）
  if (r.status === null || r.status > 127)
    stop(`${file} を合わせられませんでした（${r.stderr}）。git で戻してください。`);
  if (r.status > 0) conflicts.push(file);
  if (r.stdout.equals(actual)) return;
  write(file, r.stdout, join(root, file));
  updated.push(file);
};
/** コピー先の file が、中身 data のふつうのファイルか */
const holds = (file, data) => found(file).isFile() && readFileSync(target(file)).equals(data);
for (const file of files) {
  if (blocked.includes(file)) continue;
  if (links.has(file)) {
    if (!found(file)) {
      mkdirSync(dirname(target(file)), { recursive: true });
      symlinkSync(links.get(file), target(file));
      written.push(file);
    } else if (!sameLink(file)) kept.push(file);
    continue;
  }
  if (!found(file)) {
    write(file, content(file), join(root, file));
    written.push(file);
  } else if (mode === "update") merge(file);
  else if (!holds(file, content(file))) kept.push(file);
}
// kit.config.json などはコピー先のものなので、無いときだけ書く（違っても知らせるのは初めて書き出すときだけ。再実行と --update では、
// コピー先が埋めたものなので知らせない）
for (const [file, text] of Object.entries(created)) {
  const data = Buffer.from(text);
  if (isOmitted(omit, file)) continue;
  if (found(file)) {
    if (mode === "export" && kitVersion === undefined && !holds(file, data)) kept.push(file);
  } else if (writable(file)) {
    write(file, data);
    written.push(file);
  }
}

// .claude/settings.json には、足りない規則だけを足す。リンクなら触らずに、足りない規則を挙げる
// 読めないリンク（先が無いなど）は、規則が 1 つも無いものとして、足りない規則を挙げる
const before = destSettings() ?? (settingsAt === undefined || linked ? {} : null);
const merged = addSettings(before ?? {}, settings);
const conflicting = missingSettings(settings, merged);
const added = missingSettings(settings, before).filter((rule) => !conflicting.includes(rule));
const settingsWritable = before !== null && writable(".claude/settings.json");
if (added.length && settingsWritable) write(".claude/settings.json", asJson(merged));

const dirty = git("status", "--porcelain", "--", ...files).trim() !== "";
const version = `${head}${dirty ? "-dirty" : ""}`;
const record = Buffer.from(formatKitVersion(version, [...new Set(presets)]));
if (mode === "update" || !found(".kit-version")) write(".kit-version", record);
else if (!holds(".kit-version", record)) kept.push(".kit-version");

const presetNames = presets.join("、") || "なし";
if (mode === "update") {
  console.log(
    `${dest} を ${kitVersion.version} から ${version} に上げました（プリセット: ${presetNames}）。変えたファイル ${updated.length} 件、新しく書いたファイル ${written.length} 件。違いは、コピー先の git diff で確かめてください。`,
  );
  report("手元の変更とぶつかったファイル（<<<<<<< の印のところを直してください）:", conflicts);
  // 選んでいないプリセットに移ったファイルには、その名前（with のファイルは、一緒に選ぶプリセットとの組）を添える
  const movedTo = (file) =>
    Object.entries(manifest.presets)
      .flatMap(([name, preset]) => [[name], ...Object.keys(preset.with).map((other) => [name, other])])
      .find((names) => exportedFiles(manifest, names, listed).includes(file))
      ?.join(" と ");
  report(
    "今の版で無くなったファイル（古いまま残っているので、消してください。プリセットに移ったものを使い続けるなら、消したあと、.kit-version の presets: の行にその名前を足してコミットし、もう一度 --update を実行してください）:",
    baseFiles
      .filter((file) => !files.includes(file) && !throughLink(file) && found(file))
      .map((file) => (movedTo(file) ? `${file}（プリセット ${movedTo(file)} に移った）` : file)),
  );
} else {
  console.log(`${dest} に ${written.length} 件のファイルを書きました（プリセット: ${presetNames}）。`);
  report("すでにあって中身が違うので、上書きしなかったファイル（違いは --diff で見られます）:", kept);
  report("シンボリックリンクの先など、書けない場所なので、書かなかったファイル:", blocked);
}
if (before === null)
  console.log(".claude/settings.json を JSON のオブジェクトとして読めないので、規則を足していません。");
else if (settingsWritable)
  report(".claude/settings.json に、中核（と選んだプリセット）の規則のうち、足りなかった次のものを足しました:", added);
else
  report(".claude/settings.json はシンボリックリンクなどで書けません。足りない次の規則を、手で足してください:", added);
report(".claude/settings.json に、既存の値と違うので変えなかった規則:", conflicting);
// Git のフックは .githooks/ に 1 つにまとめる（omit で外せない）。core.hooksPath がそこを指していなければ向け、元の値を出す
// （戻すため）。kit のフックは core.hooksPath を変えるコマンドを止めるので、書き出しの道具が設定する。向けないときは理由を出して 1 で終える
const hooksSet = (() => {
  const skip = (why, list = []) => {
    console.log(
      `git の core.hooksPath を .githooks に向けませんでした（${why}）。確かめてから、git config core.hooksPath .githooks を人に頼んでください${list.length ? ":" : "。"}`,
    );
    for (const item of list) console.log(`  ${item}`);
    return false;
  };
  const kitHooks = files.filter((file) => file.startsWith(".githooks/"));
  if (!kitHooks.length) return true;
  const prefix = destGit("rev-parse", "--show-prefix");
  // git のリポジトリでない先へは、ファイルを写すだけ（理由は出す）
  if (prefix.status !== 0) {
    skip("コピー先が git のリポジトリではありません");
    return true;
  }
  if (prefix.stdout.trim()) return skip("コピー先が git のリポジトリの直下ではありません");
  // リンクされた worktree の git config は本体と共有するので、ここからは書かない
  const dirs = destGit("rev-parse", "--path-format=absolute", "--git-dir", "--git-common-dir")
    .stdout.trim()
    .split("\n");
  if (dirs.length !== 2 || dirs[0] !== dirs[1]) return skip("リンクされた worktree なので、設定が本体と共有されます");
  if (!found(".githooks")?.isDirectory()) return skip(".githooks がディレクトリではありません");
  const now = destGit("config", "--path", "--get", "core.hooksPath");
  const previous = now.status === 0 ? now.stdout.replace(/\r?\n$/, "") : null;
  // git と同じく、書いたとおりのパスを OS に渡して比べる（.. を文字列で消さない。kit/doctor.mjs と同じ）
  const pointsHere = (path) => {
    try {
      return (
        realpathSync.native(isAbsolute(path) ? path : `${dest}${sep}${path}`) ===
        realpathSync.native(target(".githooks"))
      );
    } catch {
      return false;
    }
  };
  if (previous !== null && pointsHere(previous)) return true;
  // 前に書き出した先では、承認した別の場所を書き換えない（clone し直したなどで設定が無いときだけ向ける）
  if (previous !== null && kitVersion !== undefined) return skip(`今は ${previous} を指しています`);
  // まだ有効でない .githooks/ に、kit の今の版と中身が違うフック・kit に無いフック・足りない kit のフックがあれば、黙って有効にしない
  const own = [
    ...new Set([...kitHooks, ...readdirSync(target(".githooks")).map((name) => `.githooks/${name}`)]),
  ].filter((file) => !kitHooks.includes(file) || !found(file)?.isFile() || !holds(file, content(file)));
  if (own.length) return skip("移植先の .githooks/ に kit と違うフックがあります", own);
  if (destGit("config", "core.hooksPath", ".githooks").status !== 0) return skip("git config が失敗しました");
  const undo =
    previous === null
      ? "git config --unset core.hooksPath"
      : `git config core.hooksPath '${previous.replaceAll("'", "'\\''")}'`;
  console.log(`git の core.hooksPath を ${previous ?? "未設定"} から .githooks に変えました（戻すときは ${undo}）。`);
  return true;
})();
if (written.includes("kit.config.json")) {
  const check = parseKitConfig(JSON.parse(readFileSync(target("kit.config.json"), "utf8")));
  if ("problems" in check) console.log(`kit.config.json の埋める項目: ${check.problems.join("、")}`);
}
if (mode === "export") {
  console.log(
    "次に、元のリポジトリの PORTING.md のとおり、コピー先で kit.config.json を埋め、node kit/doctor.mjs で確かめてください。",
  );
}
const unfinishedSettings = before === null || (!settingsWritable && added.length > 0 && (mode === "update" || !linked));
/** m（manifest）の、chosen（プリセットの名前）での kit.config.json のひな形（read で元のファイルを読む。無いか読めなければ null） */
const configTemplate = (m, chosen, read) => {
  try {
    return JSON.parse(createdFiles(m, chosen, read)["kit.config.json"] ?? "null");
  } catch {
    return null;
  }
};
/** コピー先の kit.config.json（読めなければ null） */
const destConfig = () => {
  try {
    return JSON.parse(readFileSync(target("kit.config.json"), "utf8"));
  } catch {
    return null;
  }
};
// kit.config.json はコピー先のものなので書き換えない。今の版で審査の対象に足したパス（移したファイルの場所など）が無ければ、
// そこを変えた PR がセキュリティの審査にかからないので、挙げて 1 で終える。前の版は中核だけのひな形と比べる（.kit-version に
// 後から足したプリセットの審査の対象を「前からあった」とみなさないように。中核のパスをコピー先で外したときは挙げない）
const missingReview =
  mode === "update"
    ? addedReviewPaths(
        configTemplate(baseManifest, [], (file) => show(kitVersion.commit, file)?.toString("utf8") ?? null),
        configTemplate(manifest, presets, readSource),
        destConfig(),
      )
    : [];
report(
  "kit.config.json の securityReviewPaths に、今の版で足した次のパスがありません。足してください（無いと、そこを変えた PR がセキュリティの審査にかかりません）:",
  missingReview,
);
if (blocked.length || conflicts.length || unfinishedSettings || missingReview.length || !hooksSet) process.exit(1);

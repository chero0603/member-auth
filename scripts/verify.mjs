// npm run verify: PR のブランチを手元で厚く確かめ、合格を最新のコミットに local-test として記録する。
// マージの関門（.claude/hooks/merge-gate.mjs）は、この記録と agent-review の合格を見てマージを通す。判定は src/verify-gate.ts。
//
// 1. Node のメジャー版が .nvmrc と同じこと（CI と同じ版で確かめる）、未コミットの変更が無いこと、HEAD が PR の最新の
//    コミットと同じこと、HEAD に最新の origin/main が入っていることを確かめる
// 2. package-lock.json のすべてのパッケージが、レジストリの決まった URL と sha512 の integrity を持つことを確かめる
// 3. 入れてある依存が今の package.json・package-lock.json のものと違うとき（前に npm ci したときの SHA-256 を
//    node_modules/ に控えて比べる）と、npm ls --all が失敗したときに入れ直す。パッケージのコードを動かす前に署名を
//    確かめるため、スクリプトを止めて npm ci し、npm audit signatures の後に、許したスクリプトを npm rebuild で動かす
// 4. npm test（npm run check と e2e）と npm run check:secrets（secretlint）を行う
// 5. すべて通ったら、HEAD に local-test の合格を記録する（説明に、確かめたときの origin/main の SHA を入れる）
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import {
  localTestDescription,
  lockfileProblems,
  needsCleanInstall,
  nodeVersionBlocker,
  verifyBlockers,
} from "../src/verify-gate.ts";

const REPO = "chero0603/member-auth";
const isWin = process.platform === "win32";
/** 前に npm ci したときの package.json・package-lock.json の SHA-256 の控え（npm ci で node_modules を作り直すと消える） */
const INSTALLED = "node_modules/.verify-install.json";

/** git・gh を実行し、出力を受け取る。シェルを通さない（引数の空白で分かれないように） */
const capture = (cmd, args) => {
  const r = spawnSync(cmd, args, { encoding: "utf8" });
  return { ok: r.status === 0, out: (r.stdout ?? "").trim(), err: (r.stderr ?? "").trim() };
};
/** npm を実行し、出力をそのまま画面に出す。Windows の npm は .cmd なのでシェルを通す（引数は固定の文字列だけ） */
const npm = (...args) => spawnSync("npm", args, { stdio: "inherit", shell: isWin }).status === 0;
const stop = (message) => {
  console.error(`\n${message}`);
  process.exit(1);
};

const nodeBlocker = nodeVersionBlocker(readFileSync(".nvmrc", "utf8"), process.versions.node);
if (nodeBlocker) stop(`npm run verify を始められません。\n- ${nodeBlocker}`);

if (!capture("git", ["fetch", "-q", "origin", "main"]).ok) {
  stop("origin の main を取得できませんでした。ネットワークを確かめて、もう一度実行してください。");
}
const head = capture("git", ["rev-parse", "HEAD"]).out;
const main = capture("git", ["rev-parse", "origin/main"]).out;
const pr = capture("gh", ["pr", "view", "--json", "number,headRefOid"]);
const prInfo = pr.ok ? JSON.parse(pr.out) : null;
const dirty = () => capture("git", ["status", "--porcelain"]).out !== "";

const blockers = verifyBlockers({
  dirty: dirty(),
  head,
  prHead: prInfo?.headRefOid ?? null,
  containsMain: capture("git", ["merge-base", "--is-ancestor", "origin/main", "HEAD"]).ok,
});
if (blockers.length) stop(`npm run verify を始められません。\n${blockers.map((b) => `- ${b}`).join("\n")}`);

const lockProblems = lockfileProblems(JSON.parse(readFileSync("package-lock.json", "utf8")));
if (lockProblems.length) {
  stop(
    `package-lock.json に、レジストリの決まった形でないパッケージがあります。入れずに止めます（人に判断を求める）。\n${lockProblems.map((p) => `- ${p}`).join("\n")}`,
  );
}

const sha256 = (file) => createHash("sha256").update(readFileSync(file)).digest("hex");
const current = { packageJson: sha256("package.json"), lock: sha256("package-lock.json") };
/** 控えを読む。無いか、形が違えば null（入れ直す） */
const readInstalled = () => {
  try {
    const v = JSON.parse(readFileSync(INSTALLED, "utf8"));
    return typeof v?.packageJson === "string" && typeof v?.lock === "string" ? v : null;
  } catch {
    return null;
  }
};
// npm 自身の検査。node_modules が package.json・package-lock.json と合わない（足りない・余分・版が違う）と失敗する
const treeOk = spawnSync("npm", ["ls", "--all"], { stdio: "ignore", shell: isWin }).status === 0;
if (needsCleanInstall({ current, installed: existsSync(INSTALLED) ? readInstalled() : null, treeOk })) {
  console.log(
    "入れてある依存が package.json・package-lock.json と合わない（か、まだ控えが無い）ので、npm ci で入れ直します。",
  );
  if (!npm("ci", "--ignore-scripts")) {
    stop("npm ci が失敗しました。package-lock.json が package.json と合っているか確かめてください。");
  }
  // パッケージのコード（インストール時のスクリプト）を動かす前に、レジストリの署名を確かめる
  if (!npm("audit", "signatures")) {
    stop("npm audit signatures が失敗しました。署名の合わないパッケージは使わないでください（人に判断を求める）。");
  }
  // package.json の allowScripts で許したパッケージだけ、インストール時のスクリプトを動かす（npm ci と同じ決まり）
  if (!npm("rebuild")) stop("npm rebuild（インストール時のスクリプト）が失敗しました。出力を確かめてください。");
  writeFileSync(INSTALLED, `${JSON.stringify(current)}\n`);
}
if (!npm("test")) stop("npm test が失敗しました。直してコミット・push してから、もう一度実行してください。");
if (!npm("run", "check:secrets"))
  stop("secretlint が失敗しました。秘密の値がコミットに入っていないか確かめてください。");

// 確かめているあいだにコミットや変更をしていたら、確かめた中身と違うので記録しない
if (capture("git", ["rev-parse", "HEAD"]).out !== head || dirty()) {
  stop("確かめているあいだに HEAD か作業ツリーが変わりました。コミット・push してから、もう一度実行してください。");
}
const posted = capture("gh", [
  "api",
  `repos/${REPO}/statuses/${head}`,
  "-f",
  "state=success",
  "-f",
  "context=local-test",
  "-f",
  `description=${localTestDescription(main)}`,
]);
if (!posted.ok) stop(`local-test を記録できませんでした（${posted.err}）。`);
console.log(
  `\n#${prInfo.number} の ${head.slice(0, 7)} に local-test の合格を記録しました（main ${main.slice(0, 7)}）。`,
);

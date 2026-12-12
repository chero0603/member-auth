// npm run verify: PR のブランチを手元で厚く確かめ、合格を最新のコミットに local-test として記録する。
// マージの関門（.claude/hooks/merge-gate.mjs）は、この記録と agent-review の合格を見てマージを通す。判定は src/verify-gate.ts。
//
// 1. 未コミットの変更が無いこと、HEAD が PR の最新のコミットと同じこと、HEAD に最新の origin/main が入っていることを確かめる
// 2. package.json・package-lock.json を変えたときだけ npm ci をする
// 3. npm test（npm run check と e2e）と npm run check:secrets（secretlint）を行う
// 4. すべて通ったら、HEAD に local-test の合格を記録する（説明に、確かめたときの origin/main の SHA を入れる）
import { spawnSync } from "node:child_process";
import { localTestDescription, needsCleanInstall, verifyBlockers } from "../src/verify-gate.ts";

const REPO = "chero0603/member-auth";
const isWin = process.platform === "win32";

/** 出力を受け取って実行する */
const capture = (cmd, args) => {
  const r = spawnSync(cmd, args, { encoding: "utf8", shell: isWin });
  return { ok: r.status === 0, out: (r.stdout ?? "").trim(), err: (r.stderr ?? "").trim() };
};
/** 出力をそのまま画面に出して実行する */
const run = (cmd, args) => spawnSync(cmd, args, { stdio: "inherit", shell: isWin }).status === 0;
const stop = (message) => {
  console.error(`\n${message}`);
  process.exit(1);
};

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

const changed = capture("git", ["diff", "--name-only", "origin/main...HEAD"]).out.split("\n");
if (needsCleanInstall(changed)) {
  console.log("依存を変えているので、npm ci で入れ直してから確かめます。");
  if (!run("npm", ["ci"]))
    stop("npm ci が失敗しました。package-lock.json が package.json と合っているか確かめてください。");
}
if (!run("npm", ["test"])) stop("npm test が失敗しました。直してコミット・push してから、もう一度実行してください。");
if (!run("npm", ["run", "check:secrets"]))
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

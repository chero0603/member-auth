// 手元の確かめ（node kit/verify.mjs）: PR のブランチを手元で厚く確かめ、合格を最新のコミットに local-test として記録する。
// マージの関門（kit/merge.mjs）は、この記録と agent-review の合格を見てマージを通す。判定は kit/gate.ts。
// コマンドは kit.config.json の commands から読む（言語やパッケージマネージャーに依らない）。
//
// 1. Node のメジャー版が nodeVersionFile と同じこと（書いてあるとき。CI と同じ版で確かめる）、未コミットの変更が無いこと、
//    HEAD が PR の最新のコミットと同じこと、HEAD に最新の origin/<既定> が入っていることを確かめる。HEAD が今の origin/<既定> の
//    上で合格済み（local-test）なら、ここで終える（--force なら続ける）
// 2. 依存を入れる（commands.install。Node のプリセットでは kit/npm-install.mjs）
// 3. 通しの確かめ（commands.test）と秘密の値の検査（commands.secrets）を行う
// 4. すべて通ったら、HEAD に local-test の合格を記録する（説明に、確かめたときの origin/<既定> の SHA を入れる）
import { defaultBranch } from "./default-branch.mjs";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { localTestBlocker, localTestDescription, nodeVersionBlocker, verifyBlockers } from "./gate.ts";
import { loadConfig, repoName } from "./load-config.mjs";

/** git・gh を実行し、出力を受け取る。シェルを通さない（引数の空白で分かれないように） */
const capture = (cmd, args) => {
  const r = spawnSync(cmd, args, { encoding: "utf8" });
  return { ok: r.status === 0, out: (r.stdout ?? "").trim(), err: (r.stderr ?? "").trim() };
};
/** kit.config.json に書いたコマンドを実行し、出力をそのまま画面に出す（リポジトリに書いた値なのでシェルを通す） */
const run = (command) => {
  const start = performance.now();
  const { status } = spawnSync(command, { stdio: "inherit", shell: true });
  console.error(`${command}（${((performance.now() - start) / 1000).toFixed(1)} 秒）`);
  return status === 0;
};
const stop = (message) => {
  console.error(`\n${message}`);
  process.exit(1);
};
const config = loadConfig();

if (config.nodeVersionFile) {
  const nodeBlocker = nodeVersionBlocker(
    config.nodeVersionFile,
    readFileSync(config.nodeVersionFile, "utf8"),
    process.versions.node,
  );
  if (nodeBlocker) stop(`node kit/verify.mjs を始められません。\n- ${nodeBlocker}`);
}

const primary = defaultBranch();
if (!capture("git", ["fetch", "-q", "origin", primary]).ok) {
  stop(`origin の ${primary} を取得できませんでした。ネットワークを確かめて、もう一度実行してください。`);
}
const head = capture("git", ["rev-parse", "HEAD"]).out;
const main = capture("git", ["rev-parse", `origin/${primary}`]).out;
const pr = capture("gh", ["pr", "view", "--json", "number,baseRefName,headRefOid"]);
const prInfo = pr.ok ? JSON.parse(pr.out) : null;
const dirty = () => capture("git", ["status", "--porcelain"]).out !== "";

const blockers = verifyBlockers({
  primary,
  base: prInfo?.baseRefName ?? null,
  dirty: dirty(),
  head,
  prHead: prInfo?.headRefOid ?? null,
  containsMain: capture("git", ["merge-base", "--is-ancestor", `origin/${primary}`, "HEAD"]).ok,
});
if (blockers.length) stop(`node kit/verify.mjs を始められません。\n${blockers.map((b) => `- ${b}`).join("\n")}`);

const repo = repoName();

// 同じコミットを同じ origin/<既定> の上で確かめて合格済みなら、やり直さない（関門が見るのと同じ判定）。--force なら必ず行う
if (!process.argv.slice(2).includes("--force")) {
  /** HEAD の local-test の記録。読めなければ undefined（全部を行う） */
  const readStatus = () => {
    const recorded = capture("gh", ["api", `repos/${repo}/commits/${head}/status`]);
    if (!recorded.ok) return undefined;
    try {
      return JSON.parse(recorded.out).statuses?.find((s) => s.context === "local-test");
    } catch {
      return undefined;
    }
  };
  if (localTestBlocker(readStatus(), main, primary) === null) {
    console.log(
      `#${prInfo.number} の ${head.slice(0, 7)} は、同じ ${primary}（${main.slice(0, 7)}）の上で local-test が合格済みなので、確かめを省きました。やり直すときは --force を付けてください。`,
    );
    process.exit(0);
  }
}

// 再実行で失敗・中断しても、同じ SHA の前回の合格でマージできないようにする。
function record(state, description) {
  const posted = capture("gh", [
    "api",
    `repos/${repo}/statuses/${head}`,
    "-f",
    `state=${state}`,
    "-f",
    "context=local-test",
    "-f",
    `description=${description}`,
  ]);
  if (!posted.ok) stop(`local-test を記録できませんでした（${posted.err}）。`);
}
record("pending", "検証中または未完了");
if (!run(config.commands.install))
  stop(`依存を入れられませんでした（${config.commands.install}）。出力を確かめてください。`);
if (!run(config.commands.test)) {
  stop(
    `通しの確かめ（${config.commands.test}）が失敗しました。直してコミット・push してから、もう一度実行してください。`,
  );
}
if (!run(config.commands.secrets)) {
  stop(
    `秘密の値の検査（${config.commands.secrets}）が失敗しました。秘密の値がコミットに入っていないか確かめてください。`,
  );
}

// 確かめているあいだにコミットや変更をしていたら、確かめた中身と違うので記録しない
if (capture("git", ["rev-parse", "HEAD"]).out !== head || dirty()) {
  stop("確かめているあいだに HEAD か作業ツリーが変わりました。コミット・push してから、もう一度実行してください。");
}
record("success", localTestDescription(main, primary));
console.log(
  `\n#${prInfo.number} の ${head.slice(0, 7)} に local-test の合格を記録しました（${primary} ${main.slice(0, 7)}）。`,
);

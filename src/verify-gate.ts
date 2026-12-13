// 手元の確かめ（npm run verify。scripts/verify.mjs）と、マージの関門（.claude/hooks/merge-gate.mjs）が使う判定。
// マージの前の確かめ（e2e を含む）は手元で行い、合格を最新のコミットに local-test として記録する。関門はその記録と、
// 確かめたときの main が今の main と同じことを見る（マージで入る中身と、確かめた中身を同じにするため）。
// CI は main へのマージのあとに軽く流すだけ（README「main を守っているものと、その限界」）

export type VerifyState = {
  /** 未コミットの変更があるか */
  dirty: boolean;
  head: string;
  /** このブランチの PR の最新のコミット。PR が無ければ null */
  prHead: string | null;
  /** HEAD に最新の origin/main が入っているか */
  containsMain: boolean;
};

/** npm run verify を始められない理由と、次にすること。始められるなら空 */
export function verifyBlockers(s: VerifyState): string[] {
  const blockers: string[] = [];
  if (s.dirty) blockers.push("未コミットの変更があります。コミットして push してから実行してください");
  if (s.prHead === null) blockers.push("このブランチの PR がありません。push して PR を作ってから実行してください");
  else if (s.prHead !== s.head) {
    blockers.push(
      "HEAD が PR の最新のコミットと違います。push するか、gh pr checkout で最新にしてから実行してください",
    );
  }
  if (!s.containsMain) {
    blockers.push("最新の origin/main が入っていません。main を取り込んで push してから実行してください");
  }
  return blockers;
}

/**
 * Node のメジャー版が .nvmrc と違えば、止める理由と切り替え方を返す。同じなら null。
 * local-test を CI（.nvmrc の版）と同じ版での合格にするため。npm run check には入れない（Claude Code には直せないので、
 * Stop フックが止まり続けないように）
 */
export function nodeVersionBlocker(nvmrc: string, version: string): string | null {
  const wanted = nvmrc.trim().match(/^v?(\d+)/)?.[1];
  if (!wanted) return `.nvmrc から Node の版を読めません（「${nvmrc.trim()}」）。26 のように数字で書いてください`;
  if (version.split(".")[0] === wanted) return null;
  return `Node ${version} で動いています。このリポジトリは Node ${wanted}（.nvmrc。CI と同じ版）で確かめます。リポジトリの直下で nvm use を実行して切り替えてから、もう一度実行してください`;
}

/** package.json・package-lock.json の SHA-256 */
export type InstallHashes = { packageJson: string; lock: string };

/**
 * npm ci が要るか。入れてある依存（前に npm ci したときの package.json・package-lock.json の SHA-256。npm run verify が
 * node_modules/ に控える）が今のものと違うとき、控えが無いとき、npm 自身の検査（npm ls --all）が失敗したときに入れ直す。
 * ブランチの差分では、main から取り込んだ依存の更新や、ほかのブランチで入れた node_modules が残っていることが分からない。
 * package.json だけを変えて lockfile を更新し忘れたときは、npm ci が「合っていない」で止めるので、マージの前に分かる
 */
export const needsCleanInstall = (s: { current: InstallHashes; installed: InstallHashes | null; treeOk: boolean }) =>
  !s.treeOk ||
  s.installed === null ||
  s.installed.packageJson !== s.current.packageJson ||
  s.installed.lock !== s.current.lock;

/** local-test の記録の説明。確かめたときの main の SHA を入れ、関門が今の main と比べる */
export const localTestDescription = (mainSha: string) => `npm test・secretlint が合格（main ${mainSha}）`;

/** マージの関門で、最新のコミットの local-test の記録を見て、止める理由を返す。通すなら null */
export function localTestBlocker(
  status: { state: string; description: string } | undefined,
  mainSha: string,
): string | null {
  if (!status) return "local-test の記録がありません。npm run verify を実行してください";
  if (status.state !== "success") return "local-test が合格していません。npm run verify の失敗を直してください";
  if (status.description !== localTestDescription(mainSha)) {
    return "local-test を確かめた後に main が進んでいます。main を取り込んで push し、npm run verify をやり直してください";
  }
  return null;
}

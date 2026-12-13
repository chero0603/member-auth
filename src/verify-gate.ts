// 手元の確かめ（npm run verify。scripts/verify.mjs）と、マージの関門（.claude/hooks/merge-gate.mjs）が使う判定。
// マージの前の確かめ（e2e を含む）は手元で行い、合格を最新のコミットに local-test として記録する。関門はその記録と、
// 確かめたときの main が今の main と同じことを見る（マージで入る中身と、確かめた中身を同じにするため）。
// CI は main へのマージのあとに軽く流すだけ（docs/dev-process.md「main を守っているものと、その限界」）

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

/** 依存を入れるレジストリ（npm の既定。.npmrc で変えていない） */
const REGISTRY = "https://registry.npmjs.org/";
const NODE_MODULES = "node_modules/";
const SHA512 = /^sha512-[A-Za-z0-9+/]+={0,2}$/;
// URL を組み立てる前に、名前と版に URL の区切り（/ の余分・..・? など）が入っていないことを確かめる
const PACKAGE_NAME = /^(?:@[\w~-][\w.~-]*\/)?[\w~-][\w.~-]*$/;
const SEMVER = /^\d+\.\d+\.\d+(?:-[\dA-Za-z-]+(?:\.[\dA-Za-z-]+)*)?(?:\+[\dA-Za-z-]+(?:\.[\dA-Za-z-]+)*)?$/;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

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

/** git patch-id --stable の出力（「<差分の指紋> <コミット>」）から、差分の指紋を取り出す。差分が無ければ null */
export const fingerprintOf = (patchId: string): string | null =>
  patchId
    .trim()
    .split(/\s+/)[0]
    ?.match(/^[0-9a-f]{40}$/)?.[0] ?? null;

/** agent-review の記録の説明。審査した PR の差分の指紋を入れ、関門が今の差分の指紋と比べる */
export const agentReviewDescription = (fingerprint: string) => `審査の止める指摘を解消（差分 ${fingerprint}）`;

/**
 * agent-review の記録を見て、止める理由を返す。通すなら null。マージの関門と、合格を新しいコミットに引き継ぐとき
 * （scripts/review-record.mjs --carry）に使う。審査したのは PR の差分なので、main を取り込んでも PR の差分（指紋）が
 * 同じなら通す。取り込んだ後の中身は npm run verify（local-test）が確かめる
 */
export function agentReviewBlocker(
  status: { state: string; description: string } | undefined,
  fingerprint: string | null,
): string | null {
  if (!status) return "agent-review の記録がありません。/pr-merge の手順で審査を通してください";
  if (status.state !== "success") return "agent-review が合格していません。/pr-merge の手順で審査を通してください";
  if (!fingerprint) return "PR の差分を読めませんでした。main を取り込んで push してから、もう一度実行してください";
  if (status.description !== agentReviewDescription(fingerprint)) {
    return "審査した後に PR の差分が変わっています。/pr-merge の 2 回目の審査を行ってください";
  }
  return null;
}

/**
 * gh api（と api.github.com を呼ぶコマンド）のうち、止めるものの理由を返す。通すなら null。
 * マージは gh pr merge だけで行い（関門が確かめる）、合格の記録（statuses）は npm run verify と
 * scripts/review-record.mjs の子プロセスだけが書く（このフックを通らない）
 */
export function ghApiBlocker(command: string): string | null {
  // 引用符やバックスラッシュで語を分けた書き方（g"h" api、stat\uses など）も同じものとして判定する
  const plain = command.replace(/["'\\]/g, "");
  if (!/\bgh\s+api\b|api\.github\.com/.test(plain)) return null;
  if (/\/merge\b|mergePullRequest|AutoMerge|\bmutation\b|--input\b|=@/.test(plain)) {
    return "API からのマージや、GraphQL の更新・ファイル入力はできません。必要なら人に頼んでください。";
  }
  if (/\bstatuses\b/.test(plain)) {
    return "合格の記録（statuses）は、npm run verify（local-test）と node scripts/review-record.mjs（agent-review）だけが書きます。";
  }
  return null;
}

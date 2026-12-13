// 手元の確かめ（kit/verify.mjs）と、マージの関門（.claude/hooks/merge-gate.mjs）と、審査の合格の記録
// （kit/review-record.mjs）が使う判定。マージの前の確かめ（e2e を含む）は手元で行い、合格を最新のコミットに local-test
// として記録する。関門はその記録と、確かめたときの main が今の main と同じことと、審査した差分の指紋を見る
// （マージで入る中身と、確かめた中身を同じにするため）。CI は main へのマージのあとに軽く流すだけ（docs/dev-process.md）

export type VerifyState = {
  /** 未コミットの変更があるか */
  dirty: boolean;
  head: string;
  /** このブランチの PR の最新のコミット。PR が無ければ null */
  prHead: string | null;
  /** HEAD に最新の origin/main が入っているか */
  containsMain: boolean;
};

/** 手元の確かめ（node kit/verify.mjs）を始められない理由と、次にすること。始められるなら空 */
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
 * local-test を CI（.nvmrc の版）と同じ版での合格にするため。検査（commands.check）には入れない（Claude Code には直せないので、
 * Stop フックが止まり続けないように）
 */
export function nodeVersionBlocker(nvmrc: string, version: string): string | null {
  const wanted = nvmrc.trim().match(/^v?(\d+)/)?.[1];
  if (!wanted) return `.nvmrc から Node の版を読めません（「${nvmrc.trim()}」）。26 のように数字で書いてください`;
  if (version.split(".")[0] === wanted) return null;
  return `Node ${version} で動いています。このリポジトリは Node ${wanted}（.nvmrc。CI と同じ版）で確かめます。リポジトリの直下で nvm use を実行して切り替えてから、もう一度実行してください`;
}

/** local-test の記録の説明。確かめたときの main の SHA を入れ、関門が今の main と比べる */
export const localTestDescription = (mainSha: string) => `手元の確かめが合格（main ${mainSha}）`;

/** マージの関門で、最新のコミットの local-test の記録を見て、止める理由を返す。通すなら null */
export function localTestBlocker(
  status: { state: string; description: string } | undefined,
  mainSha: string,
): string | null {
  if (!status) return "local-test の記録がありません。node kit/verify.mjs を実行してください";
  if (status.state !== "success") return "local-test が合格していません。node kit/verify.mjs の失敗を直してください";
  if (status.description !== localTestDescription(mainSha)) {
    return "local-test を確かめた後に main が進んでいます。main を取り込んで push し、node kit/verify.mjs をやり直してください";
  }
  return null;
}

/**
 * agent-review の記録の説明。審査した PR の差分の指紋（kit/review-fingerprint.mjs）を入れ、関門が今の差分の指紋と
 * 比べる
 */
export const agentReviewDescription = (fingerprint: string) => `審査の止める指摘を解消（差分 ${fingerprint}）`;

/**
 * agent-review の記録を見て、止める理由を返す。通すなら null。マージの関門と、合格を新しいコミットに引き継ぐとき
 * （kit/review-record.mjs --carry）に使う。審査したのは PR の差分なので、main を取り込んでも PR の差分（指紋）が
 * 同じなら通す。取り込んだ後の中身は node kit/verify.mjs（local-test）が確かめる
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
 * マージは gh pr merge だけで行い（関門が確かめる）、合格の記録（statuses）は node kit/verify.mjs と
 * kit/review-record.mjs の子プロセスだけが書く（このフックを通らない）
 */
export function ghApiBlocker(command: string): string | null {
  // 引用符やバックスラッシュで語を分けた書き方（g"h" api、stat\uses など）も同じものとして判定する
  const plain = command.replace(/["'\\]/g, "");
  if (!/\bgh\s+api\b|api\.github\.com/.test(plain)) return null;
  if (/\/merge\b|mergePullRequest|AutoMerge|\bmutation\b|--input\b|=@/.test(plain)) {
    return "API からのマージや、GraphQL の更新・ファイル入力はできません。必要なら人に頼んでください。";
  }
  if (/\bstatuses\b/.test(plain)) {
    return "合格の記録（statuses）は、node kit/verify.mjs（local-test）と node kit/review-record.mjs（agent-review）だけが書きます。";
  }
  return null;
}

/** GitHub が Issue を閉じる書き方（Closes #1、fixed: #2、Resolves owner/repo#3 など）で指した番号 */
const closedIssues = (text: string) =>
  [...text.matchAll(/\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?):?\s+(?:[\w.-]+\/[\w.-]+)?#(\d+)/gi)].map(
    (m) => m[1] ?? "",
  );

/**
 * PR が閉じる Issue の確かめ。Issue のブランチ（<種類>/<番号>-…）の PR は、本文がその Issue を閉じ、本文とコミットの
 * メッセージ（squash マージのコミットに入る）がほかの Issue を閉じないときだけ通す。並列の作業者どうしで本文を取り違え、
 * 別の Issue を閉じてしまわないように。Issue のブランチでない PR（Dependabot など）は確かめない（null）
 */
export function closesBlocker(branch: string, body: string, commitMessages: string[]): string | null {
  const issue = /^[a-z]+\/(\d+)-/.exec(branch)?.[1];
  if (!issue) return null;
  if (!closedIssues(body).includes(issue)) {
    return `本文に「Closes #${issue}」がありません（ブランチ ${branch} の Issue）。本文を確かめて直してください。`;
  }
  const others = [...new Set([body, ...commitMessages].flatMap(closedIssues))].filter((n) => n !== issue);
  if (others.length > 0) {
    const list = others.map((n) => `#${n}`).join("、");
    return `本文かコミットのメッセージが ${list} も閉じます。閉じるのはブランチの Issue（#${issue}）だけにしてください。`;
  }
  return null;
}

/**
 * 変えたファイル（changed）のうち、/security-review も行うパス（kit.config.json の securityReviewPaths。/ で終わるものは
 * ディレクトリ）に当たるもの。1 つでもあれば /pr-merge が /security-review を行う。kit.config.json（この一覧そのもの）は、
 * 一覧に書いてなくても当たる（一覧からパスを消す変更を見逃さないように）
 */
export const securityReviewFiles = (changed: string[], paths: string[]) =>
  changed.filter(
    (file) => file === "kit.config.json" || paths.some((p) => (p.endsWith("/") ? file.startsWith(p) : file === p)),
  );

// 手元の確かめ（kit/verify.mjs）と、マージの関門（kit/merge.mjs）と、審査の合格の記録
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
 * マージの後（kit/finish-branch.mjs）、main で確かめ直す理由を返す。要らなければ null。関門を通ってから GitHub がマージするまでの
 * 一瞬に別の PR が入ると、その組み合わせでは確かめていない中身が main に入る（関門では防げない）。status は PR の先頭の
 * local-test の記録、mergedOnto はマージされた直前の main の SHA（調べられなければ null）
 */
export function mergeGap(
  status: { state: string; description: string } | undefined,
  mergedOnto: string | null,
): string | null {
  if (status?.state !== "success") return "手元の確かめ（local-test）の合格を読めません";
  if (!mergedOnto) return "マージされた直前の main を調べられません";
  return status.description === localTestDescription(mergedOnto)
    ? null
    : "手元で確かめてからマージされるまでに、別の変更が main に入っています（確かめた main と違う）";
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
 * マージは kit/merge.mjs だけで行い、合格の記録（statuses）は node kit/verify.mjs と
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

/**
 * GitHub が Issue を閉じる書き方（Closes #1、fixed: #2、Resolves owner/repo#3、Fixes https://github.com/owner/repo/issues/4
 * など）で指した Issue を、`owner/repo#番号`（小文字）で返す。リポジトリを書いていなければ repo（この PR のリポジトリ）
 */
const closedIssues = (text: string, repo: string) =>
  [
    ...text.matchAll(
      /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?):?\s+(?:https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/issues\/|([\w.-]+\/[\w.-]+)#|#)(\d+)/gi,
    ),
  ].map((m) => `${(m[1] ?? m[2] ?? repo).toLowerCase()}#${m[3] ?? ""}`);

/** 閉じる Issue の表示（このリポジトリのものは #番号、ほかは owner/repo#番号） */
const label = (ref: string, repo: string) => (ref.startsWith(`${repo.toLowerCase()}#`) ? ref.slice(repo.length) : ref);

/** Issue のブランチ（<種類>/<番号>-…）の Issue の番号。ほか（Dependabot など）は undefined */
const branchIssue = (branch: string) => /^[a-z]+\/(\d+)-/.exec(branch)?.[1];

/**
 * PR が閉じる Issue の確かめ。Issue のブランチ（<種類>/<番号>-…）の PR は、本文がこのリポジトリ（repo は owner/repo）の
 * その Issue を閉じ、本文とコミットのメッセージ（squash マージのコミットに入る）がほかの開いている Issue（isOpen が
 * owner/repo#番号 で答える）を閉じないときだけ通す。並列の作業者どうしで本文を取り違え、別の Issue を閉じてしまわないように。
 * もう閉じた Issue を閉じる書き方（経緯の説明など）は、main に入っても何も起きないので止めない。止めるときは直し方も返す。
 * Issue のブランチでない PR（Dependabot など）は確かめない（null）
 */
export function closesBlocker(
  branch: string,
  body: string,
  commitMessages: string[],
  repo: string,
  isOpen: (ref: string) => boolean,
): string | null {
  const issue = branchIssue(branch);
  if (!issue) return null;
  const own = `${repo.toLowerCase()}#${issue}`;
  if (!closedIssues(body, repo).includes(own)) {
    return `本文に「Closes #${issue}」がありません（ブランチ ${branch} の Issue）。gh pr edit <PR> --body-file <ファイル> で本文を直してください。`;
  }
  const others = (texts: string[]) =>
    [...new Set(texts.flatMap((t) => closedIssues(t, repo)))].filter((r) => r !== own && isOpen(r));
  const list = (refs: string[]) => refs.map((r) => label(r, repo)).join("、");
  const inBody = others([body]);
  if (inBody.length > 0) {
    return `本文が開いている ${list(inBody)} も閉じます。閉じるのはブランチの Issue（#${issue}）だけにし、gh pr edit <PR> --body-file <ファイル> で本文を直してください。`;
  }
  const inCommits = others(commitMessages);
  if (inCommits.length > 0) {
    return (
      `コミットのメッセージが開いている ${list(inCommits)} も閉じます（squash マージのコミットに入り、main で閉じる）。` +
      "force push はできないので、新しいブランチ（origin/main から）にコミットを cherry-pick し、git commit --amend で" +
      "メッセージを直して、PR を作り直してください。"
    );
  }
  return null;
}

/**
 * 本文の囲みのコードブロック（CommonMark の fenced code block）を、それぞれ 1 文字（`）の行に置き換える。開きは行の頭
 * （字下げ 3 文字までと、箇条書きの印のあと）の 3 つ以上の ` か ~ で、` の開きの後ろに ` があれば文中のコードとみなす。
 * 閉じは開きと同じ文字で開きより短くなく、後ろは空白だけで、字下げは 3 文字まで（箇条書きの印のあとの開きは、その位置から
 * 3 文字まで）。閉じなければ本文の最後まで続く。字下げ 4 文字以上は字下げしたコードブロックの中身で、囲みにしない
 */
function withoutFencedCode(body: string): string {
  const lines: string[] = [];
  let fence = "";
  let base = 0;
  for (const line of body.split(/\r?\n/)) {
    if (fence) {
      const [, indent = "", marks = ""] = /^( *)(`{3,}|~{3,})[ \t]*$/.exec(line) ?? [];
      if (marks.startsWith(fence) && indent.length <= base + 3) fence = "";
      continue;
    }
    const [, prefix = "", marks = "", info = ""] =
      /^( {0,3}(?:(?:[-*+]|\d+[.)])[ \t]+)*)(`{3,}|~{3,})(.*)$/.exec(line) ?? [];
    if (marks && !(marks.startsWith("`") && info.includes("`"))) {
      fence = marks;
      base = prefix.trim() ? prefix.length : 0;
      lines.push("`");
    } else lines.push(line);
  }
  return lines.join("\n");
}

/**
 * Issue のブランチの PR の本文に、人を待たずに決めたことの節（## Decisions）があり、中身が書いてあるか。ひな形の説明
 * （HTML コメント）だけなら空とみなす。何も決めていなければ「なし」と書く。Issue のブランチでない PR は確かめない（null）
 */
export function decisionsBlocker(branch: string, body: string): string | null {
  if (!branchIssue(branch)) return null;
  // コードブロック（貼った出力）の中の見出しは数えない
  const text = withoutFencedCode(body.replace(/<!--[\s\S]*?-->/g, ""));
  if (/^## Decisions[ \t\r]*\n\s*(?!#{1,2} )\S/m.test(text)) return null;
  return "本文の「## Decisions」の節が無いか空です。完了条件から決まらず自分で決めたこと（無ければ「なし」）を書き、gh pr edit <PR> --body-file <ファイル> で本文を直してください。";
}

/**
 * 変えたファイル（changed）のうち、セキュリティの審査も行うパス（kit.config.json の securityReviewPaths。/ で終わるものは
 * ディレクトリ）に当たるもの。1 つでもあれば /pr-merge がセキュリティの審査を行う。kit.config.json（この一覧そのもの）は、
 * 一覧に書いてなくても当たる（一覧からパスを消す変更を見逃さないように）
 */
export const securityReviewFiles = (changed: string[], paths: string[]) =>
  changed.filter(
    (file) => file === "kit.config.json" || paths.some((p) => (p.endsWith("/") ? file.startsWith(p) : file === p)),
  );

type Result = { status: string; conclusion: string | null };
type Job = Result & { steps: (Result & { name: string })[] };

/** PR のマージ前と main の監査で同じジョブ・工程を照合する。 */
export function ciPassed(ci: Job | undefined, decisions: Job | undefined): boolean {
  const success = (item: Result) => item.status === "completed" && item.conclusion === "success";
  const passed = (job: Job | undefined, names: string[]) =>
    job !== undefined &&
    success(job) &&
    names.every((name) => job.steps.some((step) => step.name === name && success(step)));
  return (
    passed(ci, ["Install dependencies", "Check code and tests", "Check secrets"]) &&
    passed(decisions, ["Measure decisions"])
  );
}

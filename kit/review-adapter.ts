// 審査の起動方法と、全 CLI で共通の合格条件。外部コマンドの終了コード 3 は利用不能を表す。
export function reviewPlan(cli: string, codexAvailable: boolean) {
  switch (cli) {
    case "claude":
      return { agent: "サブエージェント（Read・Grep・Glob）", fallback: "/code-review medium <PR>" };
    case "copilot":
      return {
        agent: "サブエージェント（view・grep・glob）",
        fallback: "code-review サブエージェント（読み取り専用）",
      };
    case "codex":
      return codexAvailable
        ? { agent: "node scripts/codex-review.mjs --agent <名前> <パス>（bwrap・読み取り専用）", fallback: null }
        : null;
    default:
      return null;
  }
}

type Target = { head: string; fingerprint: string; security: boolean };
export function reviewVerdict({ head, fingerprint, security }: Target) {
  return `判定 ${head} 要件合格 正しさ合格 セキュリティ${security ? "合格" : "対象外"} ${fingerprint}`;
}

type Review = Target & {
  number: string;
  files: number;
  changed: string[];
  lineExists: (file: string, line: number) => boolean;
  configured: boolean;
  codexAvailable: boolean;
};

/** 自分の最新の審査コメントを照合する。根拠の内容そのものは独立した審査役が判断する。 */
export function reviewProblem(body: string, current: Review): string | null {
  const lines = body.trimEnd().split(/\r?\n/);
  if (lines.pop() !== reviewVerdict(current)) return "判定行のコミット・審査対象・差分が一致しません";
  // 説明欄は見出しと出典付きの箇条書きだけ。どの節でも独立した判定行は混在させない。
  if (!/^## 審査の結果（[1-9]\d* 回目）$/.test(lines.shift() ?? "")) return "審査の見出しがありません";
  const start = lines.findIndex((line) => line.startsWith("審査環境 "));
  if (start < 0) return "審査環境がありません";
  let section = false;
  for (const line of lines.slice(0, start)) {
    if (!line.trim()) continue;
    if (line === "## 以前からの問題" || line === "## 確認内容") section = true;
    else if (!section || !/^- .+:[1-9]\d* \S/.test(line)) return "説明欄に判定行または未対応の行があります";
  }
  const reports = lines.slice(start);
  const [, cli = "", method] = /^審査環境 (\S+) (設定|終了3|未設定)$/.exec(reports.shift() ?? "") ?? [];
  const plan = reviewPlan(cli, current.codexAvailable);
  if (!plan || !method || current.configured !== (method !== "未設定") || (method !== "設定" && !plan.fallback))
    return "独立審査の起動方法または代替手段を確認できません";
  const roles = ["要件", "正しさ"];
  if (current.security) roles.push("セキュリティ");
  for (const role of roles) {
    const scope = role === "セキュリティ" ? ` pr-${current.number}.diff ${current.files}件` : "";
    if (reports.shift() !== `${role} 合格${scope}`) return `${role}の合格または対象を確認できません`;
    const evidence = reports.shift() ?? "";
    const prefix = `${role}根拠 `;
    const match = evidence.startsWith(prefix) ? /^(.+):([1-9]\d*)$/.exec(evidence.slice(prefix.length)) : null;
    if (!match?.[1] || !current.changed.includes(match[1]) || !current.lineExists(match[1], Number(match[2])))
      return `${role}の根拠に変更ファイル:行が必要です`;
  }
  return reports.length ? "余分な審査結果があります" : null;
}

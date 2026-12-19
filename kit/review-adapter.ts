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
  // 根拠に「根拠不足で停止するテスト」などが含まれても、審査自体の失敗と混同しない。
  const incomplete = /審査できません|審査不能|不合格|未審査|根拠不足|対応できません/;
  if (lines.some((line) => !/^(要件|正しさ|セキュリティ) 合格 /.test(line) && incomplete.test(line)))
    return "完了していない審査があります";
  const reports = lines.filter((line) => /^(審査環境|要件|正しさ|セキュリティ) /.test(line));
  const [, cli = "", method] = /^審査環境 (\S+) (設定|終了3|未設定)$/.exec(reports.shift() ?? "") ?? [];
  const plan = reviewPlan(cli, current.codexAvailable);
  if (!plan || !method || current.configured !== (method !== "未設定") || (method !== "設定" && !plan.fallback))
    return "独立審査の起動方法または代替手段を確認できません";
  const roles = ["要件", "正しさ"];
  if (current.security) roles.push("セキュリティ");
  for (const role of roles) {
    const scope = role === "セキュリティ" ? `pr-${current.number}.diff ${current.files}件 ` : "";
    const prefix = `${role} 合格 ${scope}`;
    const line = reports.shift();
    if (!line?.startsWith(prefix)) return `${role}の合格または対象を確認できません`;
    const match = /^(.+?):([1-9]\d*) (\S.*)$/.exec(line.slice(prefix.length));
    if (
      !match ||
      !match[1] ||
      !current.changed.includes(match[1]) ||
      !current.lineExists(match[1], Number(match[2])) ||
      /^(審査できません|審査不能|不合格|未審査|根拠不足|対応できません)[。.]?$/.test(match[3]?.trim() ?? "") ||
      /^(なし|未確認|不明|合格|OK|確認済み|[-ー]+)[。.]?$/i.test(match[3]?.trim() ?? "")
    )
      return `${role}の根拠に変更ファイル:行と確認内容が必要です`;
  }
  return reports.length ? "余分な審査結果があります" : null;
}

// 週 1 回の定期の起動（kit/weekly.mjs）が Claude Code に渡す指示の文と、起動するかの判定。何も読み書きしない

/**
 * kit/weekly.mjs が claude -p に渡す指示の文（Orca の automation も kit/weekly.mjs を動かすだけなので、これを使う）。
 * worktree の準備（kit/worktree-setup.mjs）は、kit/weekly.mjs が起動の前に行うので、指示に入れない
 */
export const WEEKLY_PROMPT = `これは週 1 回の定期の起動で、見ている人はいない。人には質問せず、人の判断が要るところは、理由を PR コメントか Issue に残してその件を止める。
1. \`node kit/attention.mjs\` を実行し、開いている Dependabot の PR と、既定ブランチの CI の最新が失敗か、週次の変異テストに起票が要るかを見る。
2. 既定ブランチの CI の最新の失敗と、週次の変異テストの理由は、それぞれ \`.agents/skills/issue-run/SKILL.md\` の手順 1 のとおりに起票する。既定ブランチの CI が失敗なら、ここで終える（Dependabot の PR は審査しない）。
3. 開いている Dependabot の PR を、番号の小さい順に 1 つずつ、\`.agents/skills/pr-merge/SKILL.md\` を読んでその手順で審査し、合格すればマージする。人の承認が要る PR（メジャー版など）と、手順で止まる PR は、今までどおり理由を PR コメントに残して止め、次の PR に進む。
4. 最後に、マージした PR、止めた PR とその理由、起票した Issue を短くまとめる。`;

/** kit/attention.mjs の終了コード（起動できなければ null）から、次にすること */
export function weeklyStep(attentionStatus: number | null): "start" | "skip" | "stop" {
  if (attentionStatus === 0) return "start";
  return attentionStatus === 1 ? "skip" : "stop";
}

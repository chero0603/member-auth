// 権限（拒否・要承認・許可）と終了時の検査の判定を、CLI ごとの答え方から分ける部品。規則は .claude/settings.json の
// permissions を 1 か所で読み（Claude Code はそれ自体を、ほかの CLI はこのフックを通して守る）、CLI ごとにできることの違いは
// LIMITS に書く。許可（allow）は答えず、CLI 自身の権限の判定に任せる（権限を広げない）
import { readFileSync } from "node:fs";
import { deny } from "./agent-io.mjs";

/** CLI ごとの、フックでは守れない制約と、その代わりの扱い（2026-12-19 に各 CLI の公式の資料で確かめた） */
export const LIMITS = {
  claude: [],
  copilot: [
    "Stop の systemMessage を人に出さない。検査が上限まで失敗したら、もう 1 回だけ続けさせて、失敗したままであることを報告させる",
  ],
  codex: [
    "フックから人に承認を求められない（ask を返すと、フックの失敗として道具がそのまま動く）。要承認の操作は止めて、人に頼ませる",
  ],
};

/**
 * フックを呼んだ CLI。Copilot は COPILOT_PROJECT_DIR を、Claude Code は CLAUDE_PROJECT_DIR を渡し、Codex はどちらも渡さない。
 * 見分けられないときは、制約がいちばん多い Codex として扱う
 */
export const agentCli = (env = process.env) =>
  env.COPILOT_PROJECT_DIR ? "copilot" : env.CLAUDE_PROJECT_DIR ? "claude" : "codex";

let loaded;
/** .claude/settings.json の permissions（使うときに読む。読めなければ、呼んだフックの例外の扱いで止まる） */
const permissions = () =>
  (loaded ??= JSON.parse(readFileSync(new URL("../settings.json", import.meta.url), "utf8")).permissions);
export const denyRules = () => permissions().deny ?? [];
export const askRules = () => permissions().ask ?? [];

/** 規則の一覧から、道具（Bash など）の規則の中身だけ */
export const rulesOf = (list, ...tools) =>
  list
    .map((rule) => new RegExp(`^(?:${tools.join("|")})\\((.+)\\)$`).exec(rule)?.[1])
    .filter((pattern) => pattern !== undefined);

/** Bash の規則（* はどの文字列にも当たる）を、コマンドの全体に当てる正規表現にする */
const shellRule = (pattern) => new RegExp(`^(?:${pattern.split("*").map(RegExp.escape).join(".*")})$`);

/** 単純コマンド（引数を空白でつないだもの）の判定 */
export const shellDecision = (plain) => {
  const hit = (list) => rulesOf(list, "Bash").some((pattern) => shellRule(pattern).test(plain));
  return hit(denyRules()) ? "deny" : hit(askRules()) ? "ask" : "allow";
};

const DEPENDENCY = "依存の追加・更新（依存を入れるコマンドと、依存のファイルの編集）は、その場で人の承認が要ります。";

/**
 * 要承認の操作への答え。Claude Code は permissions.ask で自分が尋ねるので答えない。Copilot はフックの ask で尋ねる（答える人が
 * いない autopilot では拒否になる）。Codex は尋ねられないので止める
 */
export function askHuman(cli = agentCli()) {
  if (cli === "claude") return;
  if (cli === "copilot") {
    process.stdout.write(`${JSON.stringify({ permissionDecision: "ask", permissionDecisionReason: DEPENDENCY })}\n`);
    process.exit(0);
  }
  deny(
    `${DEPENDENCY}人の承認が要る操作を、Codex のフックは人に尋ねられないので止めました。何をしてほしいかを人に伝えて、実行を頼んでください。`,
  );
}

/** 終了時の検査を、続けて失敗させて止める回数の上限 */
export const MAX_STOP_BLOCKS = 3;

/**
 * 終了時の検査が続けて blocks 回失敗したときの扱い。"retry" は直させる、"report" は直させずに失敗したままであることを報告させる
 * （人への知らせを出せない CLI だけ、上限の次に 1 回）、"notify" は人に知らせて終える
 */
export const stopAction = (blocks, cli = agentCli()) =>
  blocks < MAX_STOP_BLOCKS ? "retry" : blocks === MAX_STOP_BLOCKS && cli === "copilot" ? "report" : "notify";

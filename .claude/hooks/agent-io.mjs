// フックの入出力を、Claude Code・Codex CLI・Copilot CLI のどれから呼ばれても同じに扱う部品。
// 3 つとも、Claude Code の出来事の名前（PreToolUse・PostToolUse・Stop）で呼ぶフックには、Claude Code と同じ形の入力
// （tool_name・tool_input）を渡す。違いは次のとおり（2026-12-19 に動かして確かめた。Codex は公式の資料）:
// - 止めるとき: 終了コード 2 では、Copilot は理由を出さず、Stop で止めても作業を続けない。終了コード 0 で JSON を返すと、
//   3 つとも理由を出して止める（PreToolUse は hookSpecificOutput、Stop は decision と reason）
// - 文脈を足すとき: Claude Code と Codex は hookSpecificOutput.additionalContext だけを読み、Codex は知らない欄がある出力を
//   失敗にする。Copilot は一番外の additionalContext だけを読む。フックの環境に COPILOT_PROJECT_DIR があれば Copilot
// - ファイルの場所: Claude Code は file_path（NotebookEdit は notebook_path、Grep・Glob は path）、Copilot は path（Grep は
//   paths）、Codex の apply_patch は command のパッチの中（*** Add File: などの行）
import { readFileSync, writeSync } from "node:fs";

/** 標準入力の JSON（読めなければ例外） */
export const readInput = () => JSON.parse(readFileSync(0, "utf8"));

/** JSON を 1 行で書いて終える（pipe への書き込みは Mac で非同期なので、同期で書いてから終える） */
const respond = (output) => {
  writeSync(1, `${JSON.stringify(output)}\n`);
  process.exit(0);
};

/** PreToolUse: 道具の呼び出しを、理由を添えて止める */
export const deny = (reason) =>
  respond({
    hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: reason },
  });

/** Stop: 終えずに、理由を次の指示として作業を続けさせる */
export const keepWorking = (reason) => respond({ decision: "block", reason });

/** PostToolUse・PostToolUseFailure: 道具の結果の後に、モデルへ文を足す */
export const addContext = (event, text) =>
  respond(
    process.env.COPILOT_PROJECT_DIR
      ? { additionalContext: text }
      : { hookSpecificOutput: { hookEventName: event, additionalContext: text } },
  );

/** apply_patch のパッチから、足す・変える・消す・移す先のファイル */
const patchFiles = (patch) =>
  [...patch.matchAll(/^\*\*\* (?:(?:Add|Update|Delete) File|Move to): (.+)$/gm)].map((m) => m[1].trim());

/**
 * 道具が開くファイルとディレクトリ（入力に書かれたまま。相対なら入力の cwd から）。tool_input が読めない形なら null
 * （呼ぶ側が止める）
 */
export function toolFiles(input) {
  const args = input?.tool_input;
  if (typeof args !== "object" || args === null || Array.isArray(args)) return null;
  if (input.tool_name === "apply_patch") return typeof args.command === "string" ? patchFiles(args.command) : null;
  const files = [];
  for (const key of ["file_path", "notebook_path", "path", "paths"]) {
    const value = args[key];
    if (value === undefined) continue;
    const list = Array.isArray(value) ? value : [value];
    if (!list.every((v) => typeof v === "string")) return null;
    files.push(...list);
  }
  return files;
}

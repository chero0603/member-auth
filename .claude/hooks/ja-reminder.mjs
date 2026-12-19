// PostToolUse・PostToolUseFailure: 道具の結果が英語でも、人への報告を日本語で書くよう、結果の後にモデルへ添える
// （AGENTS.md の決まり。長い作業の途中で英語に引きずられるのを防ぐ）
import { addContext, readInput } from "./agent-io.mjs";

let event = "PostToolUse";
try {
  const name = readInput().hook_event_name;
  if (typeof name === "string") event = name;
} catch {}
addContext(
  event,
  "ツール出力が英語でも、ユーザー向けの進捗報告・要約は日本語で書くこと。コード・識別子・コマンド・引用は原文のまま。",
);

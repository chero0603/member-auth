// Claude Code・Codex・Copilot の PreToolUse。合否の検査はフックに依存しない kit/merge.mjs で行う。
// シェルのコマンドは、permissions の deny の Bash で止め、ask の Bash（依存の変更）は人に尋ねる（判定は agent-policy.mjs）。
// 直接マージ・合格の記録の手書き・main・master への push・強制 push・フックの迂回・秘密の値のファイルは、どの構成でも止める
// （kit/merge.mjs が消えても関門が外れないように）。構成で変えるのは理由の文だけで、GitHub の流れ（kit/merge.mjs。
// 書き出した先では github のプリセット）が無いリポジトリでは、無い kit/merge.mjs を案内せず、人が行うと伝える。
import { existsSync } from "node:fs";
import { deny as block, readInput } from "./agent-io.mjs";
import { askHuman, denyRules, rulesOf, shellDecision } from "./agent-policy.mjs";
import { inspectShell, isShell } from "./shell-commands.mjs";
import { ghApiBlocker } from "../../kit/gate.ts";
process.on("uncaughtException", (e) => block(`関門を実行できません（${e.message}）。`));
const { tool_input: input, tool_name: tool = "" } = readInput();
const githubFlow = existsSync(new URL("../../kit/merge.mjs", import.meta.url));
const humanOnly =
  "このリポジトリでは、AI エージェントはマージ・main・master への push・合格の記録をしません。人が行います。";
const guide = githubFlow
  ? "直接マージはできません。審査と検査後に node kit/merge.mjs <PR 番号> <審査した SHA> を使ってください。"
  : humanOnly;
if (/^mcp__.*github/i.test(tool)) {
  if (/merge|create_commit_status|update_ref/i.test(tool)) block(guide);
  process.exit(0);
}
// matcher の外から届いたほかのツール（TaskStop など）は見ない。シェルのツールでコマンドが読めなければ止める
if (tool && tool !== "Bash") process.exit(0);
const command = input?.command;
if (typeof command !== "string") block("コマンドを確認できません。");

// Read の対象をシェルから読む場合も止める。名前の後に英字が続く語（.env に対する .environments など）は別の名前として通す。
// 名前の途中までの規則（.env.* など）は、続きが何でも止める。
const privatePaths = rulesOf(denyRules(), "Read").map((rule) => {
  const path = rule.replace(/^~?\//, "").replace(/\/?\*+$/, "");
  const end = /[^/*]\*+$/.test(rule) ? "" : "(?![A-Za-z])";
  return new RegExp(`(?:^|[/\\s='"])${RegExp.escape(path)}${end}`);
});
function checkPath(arg) {
  if (privatePaths.some((path) => path.test(arg))) block("秘密の値のファイルは扱えません。");
}

// 検索式だけを除く。-e/-f は位置引数の後にも置け、短いオプションは連結できる。
function omitPatterns(words) {
  let pattern;
  let explicit = false;
  for (let i = 1; i < words.length; i++) {
    const arg = words[i];
    if (arg === "--") {
      pattern ??= i + 1;
      break;
    }
    if (arg === "-" || !arg.startsWith("-")) {
      pattern ??= i;
      continue;
    }
    const long = /^--(regexp|file)(?:=(.*))?$/s.exec(arg);
    const short = /^-[^A-Cefmg-]*([ABCefmg])(.*)$/s.exec(arg);
    const opt = long?.[1] ?? short?.[1];
    if (opt === "regexp" || opt === "e" || opt === "file" || opt === "f") {
      explicit = true;
      const attached = long ? long[2] !== undefined : Boolean(short[2]);
      const value = attached ? (long ?? short)[2] : words[++i];
      if (value === undefined) break;
      if (opt === "file" || opt === "f") checkPath(value);
      else words[i] = "";
    } else if (
      (short && !short[2]) ||
      /^--(?:after-context|before-context|context|max-count|glob|include|exclude|color-type|type)$/.test(arg)
    )
      i++;
  }
  if (!explicit && pattern < words.length) words[pattern] = "";
}

function check(words, files) {
  files.forEach(checkPath);
  // 環境変数、制御語、実行を委ねるコマンドの後から判定する。
  while (words.length) {
    if (/^\w+=/.test(words[0])) {
      checkPath(words.shift());
      continue;
    }
    words[0] = words[0].split("/").at(-1);
    if (!/^(?:if|then|else|elif|while|until|do|!|\{|env|command|exec|sudo|time|npx|xargs)$/.test(words[0])) break;
    words.shift();
    while (words[0]?.startsWith("-")) words.shift();
  }
  if (!words.length) return;
  const cmd = words[0];
  if (words[1] === "exec" && /^(?:npm|pnpm|yarn)$/.test(cmd)) return check(["exec", ...words.slice(2)], []);
  if (cmd === "timeout") {
    let i = 1;
    while (words[i]?.startsWith("-")) {
      const option = words[i++];
      if (option === "--") break;
      if (["-s", "--signal", "-k", "--kill-after"].includes(option)) i++;
    }
    return check(words.slice(i + 1), []);
  }
  if (isShell(cmd)) {
    const flag = words.findIndex((w) => /^-[a-zA-Z]*c/.test(w));
    if (flag >= 0 && words[flag + 1]) {
      inspectShell(words[flag + 1], check);
      words[flag + 1] = "";
    }
  }
  if (cmd === "echo" || cmd === "printf") return;
  // 文を受け取る位置だけを除く。引用されたファイル名・オプションは残す。
  if ((cmd === "git" && words.includes("commit")) || (cmd === "gh" && ["issue", "pr"].includes(words[1]))) {
    const textOption = cmd === "git" ? /^(?:-[aqv]*m|--message)$/ : /^(?:--body|--title|-t|-b)$/;
    for (let i = 1; i < words.length; i++) {
      if (textOption.test(words[i])) {
        if (i + 1 < words.length) words[++i] = "";
      } else if (/^(?:--message|--body|--title)=/.test(words[i])) words[i] = "";
    }
  }
  if (/^(?:[ef]?grep|rg)$/.test(cmd)) omitPatterns(words);
  words.forEach(checkPath);
  const plain = words.join(" ");
  if (cmd === "gh" && /\bpr(?:\s+-[^\s]*(?:\s+[^-\s][^\s]*)?)*\s+merge\b/.test(plain)) block(guide);
  const reason = ghApiBlocker(plain);
  if (reason) block(githubFlow ? reason : humanOnly);
  if (cmd === "git") {
    // git clean は、確認だけの実行（最初の引数が -n か --dry-run）のほかを止める。-f を探すと、値をつなげた -e<パターン> を読み違える
    let sub = 1;
    while (words[sub]?.startsWith("-")) sub += /^-[Cc]$/.test(words[sub]) ? 2 : 1;
    if (words[sub] === "clean" && !/^(?:--dry-run$|-[dfqxX]*n)/.test(words[sub + 1] ?? ""))
      block(
        "git clean は、消したファイルを元に戻せないのでできません。確認だけなら git clean -n のように -n を最初に書き、消すのは人に頼んでください。",
      );
    const push = words.indexOf("push");
    const pushed = push >= 0 ? words.slice(push + 1) : [];
    if (
      words.some((w) => /^--no-verify$|core\.hooksPath/i.test(w)) ||
      (words.includes("commit") && words.some((w) => /^-[aqv]*n/.test(w))) ||
      pushed.some((w) => /^(?:--force|-f|\+)/.test(w))
    )
      block("main・master への直接 push やフックの迂回はできません。");
    if (pushed.some((w) => /(?:^|:)(?:refs\/heads\/)?(?:main|master)$/.test(w)))
      block(githubFlow ? "main・master への直接 push やフックの迂回はできません。" : humanOnly);
  }
  const decision = shellDecision(plain);
  if (decision === "deny") block("拒否設定に該当するコマンドです。");
  if (decision === "ask") needsApproval = true;
  return isShell(cmd);
}
/** 要承認の規則に当たる単純コマンドがあったか（拒否を先に確かめるため、全体を見てから尋ねる） */
let needsApproval = false;
inspectShell(command, check);
if (needsApproval) askHuman();

// Claude Code と Codex の PreToolUse。合否の検査はフックに依存しない kit/merge.mjs で行う。
import { readFileSync } from "node:fs";
import { inspectShell, isShell } from "./shell-commands.mjs";
import { ghApiBlocker } from "../../kit/gate.ts";
const block = (reason) => {
  console.error(reason);
  process.exit(2);
};
process.on("uncaughtException", (e) => block(`関門を実行できません（${e.message}）。`));
const { tool_input: input, tool_name: tool = "" } = JSON.parse(readFileSync(0, "utf8"));
const guide = "直接マージはできません。審査と検査後に node kit/merge.mjs <PR 番号> <審査した SHA> を使ってください。";
if (/^mcp__.*github/i.test(tool)) {
  if (/merge|create_commit_status|update_ref/i.test(tool)) block(guide);
  process.exit(0);
}
// matcher の外から届いたほかのツール（TaskStop など）は見ない。シェルのツールでコマンドが読めなければ止める
if (tool && tool !== "Bash") process.exit(0);
const command = input?.command;
if (typeof command !== "string") block("コマンドを確認できません。");

const {
  permissions: { deny },
} = JSON.parse(readFileSync(new URL("../settings.json", import.meta.url), "utf8"));
const rules = deny
  .filter((rule) => rule.startsWith("Bash("))
  .map((rule) => {
    const pattern = rule
      .slice(5, -1)
      .split("*")
      .map((part) => RegExp.escape(part))
      .join(".*");
    return new RegExp("^(?:" + pattern + ")$");
  });
// Read の対象をシェルから読む場合も止める。見本は実値を持たない。
const privatePaths = deny
  .filter((rule) => rule.startsWith("Read("))
  .map((rule) => {
    const path = rule
      .slice(5, -1)
      .replace(/^~?\//, "")
      .replace(/\/?\*+$/, "");
    return new RegExp(`(?:^|[/\\s='"])${RegExp.escape(path)}`);
  });
function checkPath(arg) {
  if (privatePaths.some((path) => path.test(arg.replace(/(^|\/)\.dev\.vars\.example$/, "$1"))))
    block("秘密の値のファイルは扱えません。");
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
  while (
    words.length &&
    /^(?:\w+=|(?:if|then|else|elif|while|until|do|!|\{|env|command|exec|sudo|time|npx|xargs)$)/.test(words[0])
  ) {
    const prefix = words.shift();
    if (prefix.includes("=")) checkPath(prefix);
    else while (words[0]?.startsWith("-")) words.shift();
  }
  if (words[1] === "exec" && /^(?:npm|pnpm|yarn)$/.test(words[0])) return check(["exec", ...words.slice(2)], []);
  if (words[0]?.split("/").at(-1) === "timeout") {
    let i = 1;
    while (words[i]?.startsWith("-")) {
      const option = words[i++];
      if (option === "--") break;
      if (["-s", "--signal", "-k", "--kill-after"].includes(option)) i++;
    }
    return check(words.slice(i + 1), []);
  }
  if (!words.length) return;
  const cmd = words[0].split("/").at(-1);
  words[0] = cmd;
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
  if (reason) block(reason);
  if (cmd === "git") {
    const push = words.indexOf("push");
    if (
      words.some((w) => /^--no-verify$|core\.hooksPath/i.test(w)) ||
      (words.includes("commit") && words.some((w) => /^-[aqv]*n/.test(w))) ||
      (push >= 0 && words.slice(push + 1).some((w) => /^(?:--force|-f|\+)|(?:^|:)(?:refs\/heads\/)?main$/.test(w)))
    )
      block("main への直接 push やフックの迂回はできません。");
  }
  if (rules.some((rule) => rule.test(plain))) block("拒否設定に該当するコマンドです。");
  return isShell(cmd);
}
inspectShell(command, check);

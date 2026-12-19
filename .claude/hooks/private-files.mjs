// PreToolUse（ファイルを読む・書く・探す道具と、Codex の apply_patch）: .claude/settings.json の permissions.deny の
// Read・Edit・Write の対象（秘密の値のファイル）を、読ませも書かせもしない。Claude Code は deny そのもので止めるが、
// Copilot CLI はリポジトリの deny を読まず、Codex の apply_patch には deny が無いので、同じ一覧をここで当てる。
// 入力が読めないときも止める。シェルから開くものは merge-gate.mjs が止める
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { deny, readInput, toolFiles } from "./agent-io.mjs";

const unreadable = "入力を読めず、秘密の値のファイルかを確かめられないので止めました。";
process.on("uncaughtException", () => deny(unreadable));

const root = fileURLToPath(new URL("../../", import.meta.url));
const {
  permissions: { deny: rules },
} = JSON.parse(readFileSync(new URL("../settings.json", import.meta.url), "utf8"));

/** glob（** はどの深さでも、* と ? は / をまたがない）を正規表現の文字列にする */
const glob = (text) =>
  text
    .split(/(\*\*\/|\*\*|\*|\?)/)
    .map((part) =>
      part === "**/"
        ? "(?:.*/)?"
        : part === "**"
          ? ".*"
          : part === "*"
            ? "[^/]*"
            : part === "?"
              ? "[^/]"
              : RegExp.escape(part),
    )
    .join("");

/**
 * 規則の対象（Claude Code の書き方: //x は絶対、~/x はホーム、/x はリポジトリの直下から、ほかはどの深さでも）を、絶対パスに
 * 当てる正規表現にする。x/** は x そのもの（ディレクトリの中の名前の一覧）にも当てる。Mac は大文字と小文字を区別せずに
 * 同じファイルを開くので、区別しない
 */
const toRegExp = (pattern) => {
  const [base, rest] = pattern.startsWith("//")
    ? ["/", pattern.slice(2)]
    : pattern.startsWith("~/")
      ? [`${homedir()}/`, pattern.slice(2)]
      : pattern.startsWith("/")
        ? [root, pattern.slice(1)]
        : [null, pattern];
  const body = rest.endsWith("/**") ? `${glob(rest.slice(0, -3))}(?:/.*)?` : glob(rest);
  return new RegExp(`${base === null ? "(?:^|/)" : `^${RegExp.escape(base.replace(/\/?$/, "/"))}`}${body}$`, "i");
};

const privatePaths = rules
  .map((rule) => /^(?:Read|Edit|Write)\((.+)\)$/.exec(rule)?.[1])
  .filter((pattern) => pattern !== undefined)
  .map(toRegExp);

const input = readInput();
const files = toolFiles(input);
if (files === null) deny(unreadable);
const cwd = typeof input.cwd === "string" ? input.cwd : process.cwd();
if (files.some((file) => privatePaths.some((path) => path.test(resolve(cwd, file)))))
  deny(
    "秘密の値のファイルは扱えません（.claude/settings.json の permissions.deny）。必要なら、何をしてほしいかを人に伝えてください。",
  );

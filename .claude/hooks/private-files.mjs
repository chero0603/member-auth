// PreToolUse（ファイルを読む・書く・探す道具と、Codex の apply_patch）: .claude/settings.json の permissions.deny の
// Read・Edit・Write の対象（秘密の値のファイル）を、読ませも書かせもしない。Claude Code は deny そのもので止めるが、
// Copilot CLI はリポジトリの deny を読まず、Codex の apply_patch には deny が無いので、同じ一覧をここで当てる。
// 中身を検索する道具（Grep）は、起点がリポジトリの外の拒否の対象を含むディレクトリ（ホームなど）なら止める。リポジトリの中の
// 対象は .gitignore にあり、Claude Code と Copilot の検索は .gitignore の対象を読まない（Copilot は読ませる設定も持たない。
// 2026-12-19 に確かめた）ので、リポジトリ全体の検索は止めない。シンボリックリンクは、リンクの先でも確かめる。
// 入力が読めないときも止める。シェルから開くものは merge-gate.mjs が止める
import { readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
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

/** Mac は大文字と小文字を区別せずに同じファイルを開くので、パスはどれも区別せずに比べる */
const fold = (path) => path.replace(/\/+$/, "").toLowerCase() || "/";
/** path が dir そのものか、その下か */
const within = (path, dir) => {
  const [p, d] = [fold(path), fold(dir)];
  return p === d || p.startsWith(d === "/" ? "/" : `${d}/`);
};

/**
 * 規則の対象（Claude Code の書き方: //x は絶対、~/x はホーム、/x はリポジトリの直下から、ほかはどの深さでも）を、絶対パスに
 * 当てる正規表現と、glob の前までの決まった場所（どの深さでもの規則は無い）にする。x/** は x そのもの（ディレクトリの中の
 * 名前の一覧）にも当てる
 */
const toRule = (pattern) => {
  const [base, rest] = pattern.startsWith("//")
    ? ["/", pattern.slice(2)]
    : pattern.startsWith("~/")
      ? [`${homedir()}/`, pattern.slice(2)]
      : pattern.startsWith("/")
        ? [root, pattern.slice(1)]
        : [null, pattern];
  const body = rest.endsWith("/**") ? `${glob(rest.slice(0, -3))}(?:/.*)?` : glob(rest);
  return {
    regexp: new RegExp(`${base === null ? "(?:^|/)" : `^${RegExp.escape(base.replace(/\/?$/, "/"))}`}${body}$`, "i"),
    fixed: base === null ? null : join(base, rest.split(/[*?]/)[0]),
  };
};

const privateRules = rules
  .map((rule) => /^(?:Read|Edit|Write)\((.+)\)$/.exec(rule)?.[1])
  .filter((pattern) => pattern !== undefined)
  .map(toRule);
/** リポジトリの外にある対象の決まった場所（そこを含むディレクトリを起点に、中身を検索させない） */
const outside = privateRules.map((rule) => rule.fixed).filter((fixed) => fixed !== null && !within(fixed, root));

/** リンクを辿った先（まだ無いファイルは、ある親ディレクトリの先に名前を付ける） */
const real = (path) => {
  try {
    return realpathSync(path);
  } catch {
    return path === dirname(path) ? path : join(real(dirname(path)), basename(path));
  }
};

const input = readInput();
const files = toolFiles(input);
if (files === null) deny(unreadable);
const cwd = typeof input.cwd === "string" ? input.cwd : process.cwd();
/** 道具が開く場所（書いたままと、リンクを辿った先） */
const targets = (list) => list.flatMap((file) => [resolve(cwd, file), real(resolve(cwd, file))]);
const reason =
  "秘密の値のファイルは扱えません（.claude/settings.json の permissions.deny）。必要なら、何をしてほしいかを人に伝えてください。";
if (targets(files).some((path) => privateRules.some((rule) => rule.regexp.test(path)))) deny(reason);
// 中身を検索する道具は、起点（書かなければ cwd）が対象を含むディレクトリなら止める
if (input.tool_name === "Grep") {
  const roots = targets(files.length ? files : ["."]);
  if (roots.some((dir) => outside.some((fixed) => within(fixed, dir)))) deny(reason);
}

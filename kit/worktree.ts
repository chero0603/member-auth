// worktree の準備（kit/worktree-setup.mjs）の判定。.worktreeinclude に挙げた、git に入らないファイル（手元の設定など）を、
// 元の作業ツリーから写す。Claude Code の worktree（claude -w、サブエージェントの worktree）も .worktreeinclude を読むので、
// どの作り方の worktree でも同じものがそろう

/**
 * 秘密の値を入れるファイルの名前（.env・.dev.vars で始まる名前。Mac・Windows のファイルシステムは大文字小文字を区別しないので、
 * 区別しない）。.worktreeinclude に挙げてあっても写さない（.claude/settings.json の deny と同じ考え方）
 */
const SECRET = /(?:^|\/)(?:\.env|\.dev\.vars)/i;
/** 作業ツリーの外を指しうるパス（.. の段、Windows の区切りの \、ドライブ文字） */
const outside = (path: string) => path.includes("\\") || /^[A-Za-z]:/.test(path) || path.split("/").includes("..");
/** gitignore の形のパターン（Claude Code は読むが、ここでは 1 行に 1 つのファイルだけを読む） */
const PATTERN = /[*?[]|^!/;

/** .worktreeinclude の中身から、写すパス（1 行に 1 つ。空の行と # の行は読まない。先頭の ./ と / は取る） */
export const includeEntries = (text: string) =>
  text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith("#"))
    .map((line) => line.replace(/^\.?\/+/, ""));

/** git worktree list --porcelain の出力から、元の作業ツリー（最初の worktree）のパス。読めなければ null */
export const mainWorktree = (porcelain: string) => {
  const first = porcelain.split(/\r?\n/)[0] ?? "";
  return first.startsWith("worktree ") ? first.slice("worktree ".length) : null;
};

/** 1 つのパスを写すか。写さないときは理由 */
export type CopyDecision = { path: string; copy: boolean; reason: string };

/**
 * 写すかどうかの判定。写すのは、元の作業ツリーにあり、git が管理しておらず（管理しているものは worktree にもう同じものがある）、
 * 写す先にまだ無く（手元で変えたものを上書きしない）、秘密の値でなく、作業ツリーの中のパスだけ
 */
export function copyPlan(
  entries: string[],
  has: {
    tracked: (p: string) => boolean;
    inSource: (p: string) => "file" | "directory" | "missing";
    inTarget: (p: string) => boolean;
  },
): CopyDecision[] {
  return entries.map((path) => {
    const skip = (reason: string) => ({ path, copy: false, reason });
    if (outside(path)) return skip("作業ツリーの外を指しうるパスです（..、\\、ドライブ文字は使えません）");
    if (PATTERN.test(path)) return skip("パターンは読みません（1 行に 1 つのファイルを書きます）");
    if (SECRET.test(path)) return skip("秘密の値のファイルは写しません");
    if (has.tracked(path)) return skip("git が管理しているので、worktree にもう同じものがあります");
    const kind = has.inSource(path);
    if (kind === "missing") return skip("元の作業ツリーにありません");
    if (kind === "directory") return skip("ディレクトリは写しません（1 行に 1 つのファイルを書きます）");
    if (has.inTarget(path)) return skip("すでにあります（上書きしません）");
    return { path, copy: true, reason: "" };
  });
}

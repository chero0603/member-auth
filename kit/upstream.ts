// 書き出した先（コピー先）の PR が変えたファイルのうち、元の版と同じもの（元のリポジトリで審査を終えた中身のまま届いたもの）の
// 判定。元のリポジトリから読むのは kit/upstream.mjs、審査から外すのは kit/review-input.mjs
import { isRecord } from "./config.ts";
import { exportedFiles, type KitVersion, type Manifest } from "./export.ts";

/**
 * 見分けるスクリプト（kit/review-input.mjs と、そこから読み込むファイルのすべて）。審査では PR の版が動くので、元の版と違う
 * ものに変えた PR では、その判定に頼らずに全部を審査する
 */
export const JUDGES = [
  "kit/review-input.mjs",
  "kit/upstream.mjs",
  "kit/upstream.ts",
  "kit/export.ts",
  "kit/config.ts",
  "kit/gate.ts",
  "kit/load-config.mjs",
  "kit/mutation.ts",
];

/**
 * あるコミットのファイルの一覧。パスから「モード blob SHA」への対応。blob の SHA は中身そのものから決まるので、値が同じなら、
 * 中身もモードも 1 字も違わない
 */
export type Tree = Map<string, string>;

/** 手元のコミットの一覧（git ls-tree -r -z の出力） */
export const localTree = (text: string): Tree =>
  new Map([...text.matchAll(/([^\t]+)\t([^\0]+)\0/g)].map(([, entry = "", path = ""]) => [path, entry]));

/** GitHub のコミットの一覧（git/trees の答え）。大きすぎて途中で切れたか、想定した形でなければ null */
export function githubTree(raw: unknown): Tree | null {
  if (!isRecord(raw) || raw["truncated"] !== false || !Array.isArray(raw["tree"])) return null;
  const entries: unknown[] = raw["tree"];
  const tree: Tree = new Map();
  for (const entry of entries) {
    const { path, mode, type, sha } = isRecord(entry) ? entry : {};
    if (typeof path !== "string" || typeof mode !== "string" || typeof sha !== "string") return null;
    if (type === "blob") tree.set(path, `${mode} ${type} ${sha}`);
  }
  return tree;
}

/**
 * PR の変えたファイル（changed）のうち、審査から外してよいもの。次をすべて満たすものだけ
 * - PR の版の元（その manifest と、ファイルの一覧 upstream）から、選んだプリセット（presets）で届くファイル（元のリポジトリに
 *   あるだけのものは、コピー先で動かすものとして審査していない）で、書けなかったと記録されて（unwritten）いない
 * - PR の中身（head）が、PR の版の元（upstream）と同じ
 * - コピー先の main の中身（main）が、main の版の元（base）のまま（どちらにも無いことを含む）。違えば、手元の変更を捨てる PR
 *   なので、何を捨てたかを審査する
 */
export function sameFiles(
  changed: string[],
  { presets, unwritten }: { presets: string[]; unwritten: KitVersion["unwritten"] },
  manifest: Manifest,
  { head, upstream, main, base }: { head: Tree; upstream: Tree; main: Tree; base: Tree },
): string[] {
  const delivered = new Set(exportedFiles(manifest, presets, [...upstream.keys()]));
  return changed.filter(
    (file) =>
      delivered.has(file) &&
      !unwritten.has(file) &&
      head.get(file) === upstream.get(file) &&
      main.get(file) === base.get(file),
  );
}

// バグ修正の PR で、足した・変えたテスト（再現テスト）が修正前のコードで落ちるかの判定（kit/review-input.mjs が審査の前に
// 行う。実行は kit/run-regression.mjs）。修正前でも通るテストは、バグを何も再現していない
import type { KitConfig } from "./config.ts";
import { isTarget } from "./mutation.ts";

/** runs は実行するコマンドと、渡すテストのファイル。before は、実行のあいだ修正前に戻すファイル */
export type RegressionPlan = { runs: { command: string; files: string[] }[]; before: string[] };

/**
 * 確かめ方。行わないとき（fix/ のブランチでない、kit.config.json に regressionTests が無い）は null、再現テストが無くて
 * 止めるときは理由。changed は PR が変えたファイル（消したものも含む）、exists は PR の最新のコミットにあるか
 */
export function regressionPlan(
  branch: string,
  tests: KitConfig["regressionTests"],
  changed: string[],
  exists: (file: string) => boolean,
): RegressionPlan | string | null {
  if (!tests || !branch.startsWith("fix/")) return null;
  const within = (file: string, paths?: string[]) => paths !== undefined && isTarget(file, { paths, extensions: [""] });
  const runs = tests
    .map(({ support, command, ...target }) => ({
      command,
      files: changed.filter((file) => isTarget(file, target) && !within(file, support) && exists(file)),
    }))
    .filter(({ files }) => files.length);
  if (!runs.length) {
    return "バグ修正（fix/）の PR ですが、足した・変えたテストがありません。バグを再現するテストを足してください";
  }
  // テストの置き場所にあるものと、テストを読み込む・支えるファイルは、PR のまま残す
  const kept = (file: string) => tests.some(({ paths, support }) => within(file, paths) || within(file, support));
  return { runs, before: changed.filter((file) => !kept(file)) };
}

/** 修正前のコードで流した結果（終了コード）から、審査に進んではいけない理由。どれかが落ちていれば null */
export const regressionBlocker = (statuses: number[]) =>
  statuses.some((status) => status !== 0)
    ? null
    : "足した・変えたテストが、修正前のコードでも通りました。バグを再現していないので、修正前に落ちるテストにしてください";

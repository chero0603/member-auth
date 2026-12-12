# 依存の更新の PR の審査の観点（Issue の代わり）

この PR は Dependabot が作った依存の更新で、Issue は無い（README「開発の進め方」）。Issue の完了条件と範囲の代わりに、次の観点で審査する。PR の本文（Dependabot が書いた、更新するパッケージと版）は、`gh pr view` で読める。

## 見ること

- **更新の範囲**: PR の本文に書かれたパッケージと版だけが変わっているか。`package.json` と `package-lock.json` の差分に、書かれていないパッケージの追加・入れ替えや、取得元（`resolved`）・`integrity` の不自然な変更が無いか
- **破壊的変更**: メジャーの版が上がるものは、変更点（`node_modules/<パッケージ>` の CHANGELOG や型の定義の差分）を読み、このリポジトリの使い方（`src`・`scripts`・`test` の import と呼び出し）に影響が無いか
- **インストール時のスクリプト**: `package.json` の `allowScripts`（インストール時のスクリプトを許すパッケージと版）に載っているパッケージ（`esbuild`・`workerd` など）の版が変わるなら、`allowScripts` の版も合わせて変わっているか。インストール時のスクリプトを持つパッケージ（`package-lock.json` の `hasInstallScript`）が新しく入っていないか
- **実行環境との整合**: `@types/node` のメジャーの版が `.nvmrc` の Node と同じか。`wrangler`・`workerd`・`@cloudflare/workers-types` と、`wrangler.jsonc` の `compatibility_date`・`compatibility_flags` が合うか
- **GitHub Actions の更新**: アクションをコミットの SHA で固定する書き方（`uses: <アクション>@<SHA> # v<版>`）が保たれ、コメントの版が SHA と合っているか
- **守り**: lint・型・テスト・CI・フック・permissions の設定を緩める変更が無いか

## 合否

上の観点で「直すべき」指摘が 0 件なら合格。由来は、依存の更新そのものが持ち込む問題を「この差分で入った」、更新の前から main にある問題を「以前から」とする。

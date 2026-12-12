# 依存の更新の PR の審査の観点（Issue の代わり）

この PR は Dependabot が作った依存の更新で、Issue は無い（README「開発の進め方」）。Issue の完了条件と範囲の代わりに、次の観点で審査する。PR の本文（Dependabot が書いた、更新するパッケージと版、リリースノートや変更履歴の抜粋）は、別のファイルで渡される。作業ツリーの `node_modules` は更新の前の版のままなので、変更点の確認には使わない（PR の本文と lockfile を読む。型の検査とテストは、CI が新しい版で行う）。

## 見ること

- **更新の範囲**: PR の本文に書かれたパッケージと版だけが変わっているか。`package.json` と `package-lock.json` の差分に、書かれていないパッケージの追加・入れ替えや、取得元（`resolved`）・`integrity` の不自然な変更が無いか（推移的な依存の更新は、どのパッケージの更新に伴うものかを lockfile で確かめる）
- **破壊的変更**: メジャーの版が上がるものに加えて、版を固定しているもの（`package.json` で `^`・`~` が付かないもの。README の業務ルールが特定の版の振る舞いに頼る `better-auth` など）と、日付で版を付けるもの（`workerd`・`@cloudflare/workers-types`）は、PR の本文の変更点を読み、このリポジトリの使い方（`src`・`scripts`・`test` の import と呼び出し、README「設計書からの変更点・実装で決めたこと」）に影響が無いか
- **インストール時のスクリプト**: `package.json` の `allowScripts`（インストール時のスクリプトを許すパッケージと版）に載っているパッケージ（`esbuild`・`workerd` など）の版が変わるなら、`allowScripts` の版も合っているか。合わなければ「直すべき」とする（人が `allowScripts` を直す）。インストール時のスクリプトを持つパッケージ（`package-lock.json` の `hasInstallScript`）が新しく入っていないか
- **実行環境との整合**: `@types/node` のメジャーの版が `.nvmrc` の Node と同じか（違えば「直すべき」。Node の版を上げるかは人が決める）。`wrangler`・`workerd`・`@cloudflare/workers-types` と、`wrangler.jsonc` の `compatibility_date`・`compatibility_flags` が合うか
- **GitHub Actions の更新**: アクションをコミットの SHA で固定する書き方（`uses: <アクション>@<SHA> # v<版>`）が保たれ、コメントの版が SHA と合っているか
- **守り**: lint・型・テスト・CI・フック・permissions の設定を緩める変更が無いか

## 合否

「この差分で入った」かつ「直すべき」指摘が 0 件なら合格。由来は、依存の更新が持ち込む問題を（上の観点に挙げていないものでも）「この差分で入った」、更新の前から main にある問題を「以前から」とする。合格しても、マージの前に人が承認する（`.claude/skills/pr-merge/SKILL.md`）。

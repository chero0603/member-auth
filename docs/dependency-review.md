# 依存の更新の PR の観点（このリポジトリに固有のもの）

Dependabot の PR を審査するとき、`.agents/skills/pr-merge/dependency-review.md` の観点に加えて、次を確かめます（`kit.config.json` の `docs.dependencyReview`。`kit/review-input.mjs` が審査役に渡す）。

- **更新の範囲**: `package-lock.json` の形（すべてのパッケージがレジストリの決まった URL と sha512 の integrity を持つこと）は、`node kit/verify.mjs` が依存を入れるとき（`kit/npm-install.mjs`）に確かめる
- **破壊的変更**: 版を固定しているもの（`better-auth` など）と、日付で版を付けるもの（`workerd`・`@cloudflare/workers-types`）
- **インストール時のスクリプト**: `package.json` の `allowScripts` に版で載ったパッケージ（`"<名前>@<版>"`。`esbuild` など）の版が変わるなら、`allowScripts` の版も合っているか（合わなければ止める指摘）。名前で載ったパッケージ（`"workerd": true`）は、版が変わっても `allowScripts` を直さない（その版の変更は、`/pr-merge` の「Dependabot の PR」で人の承認を求める）。`package-lock.json` で `hasInstallScript` を持つパッケージが新しく入っていないか。合わない版や新しく入ったものは、`allowScripts` に載っていないので、手元の確かめとマージ後の CI の `npm ci` が、どのスクリプトも動かさずに止まる。許すか断るかを人が決めて `allowScripts` に書く手順は、`docs/setup.md` の「インストール時のスクリプトで止まったとき」
- **実行環境**: `@types/node` のメジャー版が `.nvmrc` と同じか（違えば止める指摘）。`wrangler`・`workerd` と `wrangler.jsonc` の `compatibility_date`・`compatibility_flags` が合うか

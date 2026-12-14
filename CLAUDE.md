# member-auth

会員ログイン・マイページ基盤。Cloudflare Workers + Hono + Better Auth + D1。画面は Hono の `html` で組み立て、自前のブラウザ用 JavaScript は `src/client/*.client.js` だけ。

## 確かめるコマンド

- `npm run check`: 整形・lint（型情報つき）・型・迂回の検査・未使用・文書の検査・単体テスト（数秒）。作業を終える前に通す
- `npm test`: `npm run check` と e2e（約 1 分）。e2e の項目は `e2e/` の `step`
- `npm run verify`: PR のブランチで `npm test` と secretlint を行い、合格を `local-test` として記録する。マージの関門はこれを見る
- 単体テスト 1 本: `node --test test/phone.test.ts`。整形を直す: `npm run format`
- 画面を動かす: `npm run dev:isolated`（URL は出力に出る。ダミーの設定で、確認コードは出力の `[mail]` の行に出る）。見た目は Playwright（`node_modules/playwright`）で画面写真を撮って見る。止める: `npm run dev:isolated -- --stop`

lint や型の指摘は、抑止コメントや `as` で黙らせずに原因を直す。ルール自体が合わないと考えたら、直さずに止まって理由を伝える。

## 人だけが行う操作

本番（Cloudflare）に届く操作と、実際の秘密の値（リポジトリの外の `~/.config/member-auth/dev.vars`。直下に `.dev.vars` が残っていれば、それも）を読むこと・それを使う起動（`npm run dev`、`wrangler dev`）は、permissions で拒否している（一覧は `.claude/settings.json` の `deny`）。必要になったら、何をしてほしいかを人に伝える。拒否している語を書いただけのコマンド（コミットの件名など）も止まるので、本文はファイルで渡す。

依存の追加・更新（`npm install` など、`package.json`・`package-lock.json` の編集）は、その場で人の承認が要る。ほかのガードの設定とマイグレーションの追加に承認は要らないが、変えたことを PR の説明に書く（審査で見る）。当て済みのマイグレーションは書き換えず、新しいファイルを足す（`npm run check` が止める）。ガード（lint、permissions、フック、マージの関門）は、うっかりを止める柵として置いている。柵を迂回しない。抜け道は、事故で書いてしまう形のときだけ問題として扱う。

## 誤解しやすい点

- `wrangler dev` に `--env-file` を渡すと `.dev.vars` は読まれない。`npm run dev` はこれで `~/.config/member-auth/dev.vars` を渡し、`dev:isolated` と e2e はダミーの設定を渡す
- `*.client.js` は wrangler の `rules` で文字列として取り込まれ、Worker から配信される
- `src/infra/schema.ts` は `scripts/generate-migration.mjs` から Node で直接読まれる
- 相対 import には `.ts` を付ける（Node から `src` を直接読むため）
- 業務ルールの正本は `docs/rules.md`。変えるのは、Issue にそう書かれているときだけ

## 作業の流れ

人は要件を決め、Claude が実装・品質・セキュリティを担う（`docs/dev-process.md`）。

- 要件定義: `/issue-new <やりたいこと>`。人が承認したら、そのまま `/issue-run` の手順で続ける
- 着手からマージ: `/issue-run <Issue 番号>`。Dependabot の PR は `/pr-merge <PR 番号>`。本番へのデプロイ（本番に出るファイルは `kit.config.json` の `deployPaths`）は人が行う
- 1 つの Issue は 1 つの PR で終える（PR の `Closes` で Issue が閉じるため）。分けたいときは、先に PR ごとの sub-issue を作る
- 人が見送りを決めた Issue は、理由をコメントして `gh issue close <番号> --reason "not planned"` で閉じ、Done を確かめる（Backlog に戻さない）
- 運用方針・権限の範囲・秘密の扱い・ツールや依存の採否・外部サービスの設定・業務ルールの変更など、人の判断が要る点は推測で進めずに聞く。質問は 1 回にまとめ、推奨案を添える

## 範囲外で見つけた問題

作業中や審査で見つけた範囲外の問題は、その PR では直さず、`docs/dev-process.md`「Issue の優先度」の起票の手順で扱う（critical・high は起票、ほかは 1 行で残す）。

## 規則を足すとき

毎回守らせたいことは、文書に書く前に、型・lint・テスト・フックで止められないかを考える。同じ誤りが 2 回起きたら、まずそこに入れる。文書には Claude がコードから分からないことだけを、1 か所にだけ書く（ほかからは参照する）。

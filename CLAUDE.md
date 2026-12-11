# member-auth

会員ログイン・マイページ基盤。Cloudflare Workers + Hono + Better Auth + D1。画面は Hono の `html` で組み立て、自前のブラウザ用 JavaScript は `src/client/*.client.js` だけ。

## 確かめるコマンド

- `npm run check`: 整形・lint（型情報つき）・型・迂回の検査・未使用・単体テスト（数秒）。作業を終える前に通す。Stop フックも同じものを実行する
- `npm test`: `npm run check` と e2e 29 項目（約 1 分）。PR を出す前に通す
- 単体テスト 1 本: `node --test test/phone.test.ts`。整形を直す: `npm run format`
- 画面で動きを確かめる: `verify-member-auth` スキルの手順で、`npm run dev:isolated`（http://localhost:8790。ダミーの設定で、確認コードは出力に出る）の起動・確認・停止を 1 回の実行で行う（サンドボックスの中では、コマンドごとに `localhost` が分かれる）

lint や型の指摘は、抑止コメントや `as` で黙らせずに原因を直す。ルール自体が合わないと考えたら、直さずに止まって理由を伝える。

## 人だけが行う操作

次は permissions で拒否している。必要になったら、何をしてほしいかを人に伝える。

- 実際の秘密の値（`.dev.vars`）を読むこと、それを使う起動（`npm run dev`、`wrangler dev`）
- デプロイ、`wrangler secret`・`wrangler login`、`--remote` の操作

ガードの設定（`package.json`、`tsconfig.json`、`.oxlintrc.json`、`biome.json`、`knip.json`、`.claude/`、`.github/`、`.githooks/`、`scripts/check-bypass.mjs`）とマイグレーションの編集は、その場で人の承認が要る。

CI の定義（`.github/workflows/`）を変えるコミットは、gh のトークンに `workflow` の権限が無いため、GitHub が push を拒否する。承認を得て編集したら、そのブランチの push を人に頼む。

`npm install`（パッケージ・Chromium・git のフックの設定）は、サンドボックスの中では失敗する（`.git/config` とブラウザーのキャッシュに書けない）。必要になったら人に頼む。

## 誤解しやすい点

- `wrangler dev` に `--env-file` を渡すと `.dev.vars` は読まれない。`dev:isolated` と e2e はこれでダミーの設定を使う
- `*.client.js` は wrangler の `rules` で文字列として取り込まれ、Worker から配信される
- `src/infra/schema.ts` は `scripts/generate-migration.mjs` から Node で直接読まれる
- 相対 import には `.ts` を付ける（Node から `src` を直接読むため）
- 業務ルール（10 分ルール、新しい端末での追加確認、電話番号の付け替え、再送の間隔など）の正本は README の「設計書からの変更点・実装で決めたこと」。変えるのは、Issue にそう書かれているときだけ

## 作業の流れ

1. Status が Todo の Issue に `/issue-start <番号>` で着手する
2. Issue の完了条件にあることだけを実装する。範囲外で見つけた問題は直さず、Issue にして報告する
3. `npm test` を通し、変えた振る舞いを `verify-member-auth` スキルで実際に動かす
4. `/pr-open` で PR を出し、`/pr-merge` でレビューとマージを行う。本番へのデプロイは人が行う

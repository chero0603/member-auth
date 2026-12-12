# member-auth

会員ログイン・マイページ基盤。Cloudflare Workers + Hono + Better Auth + D1。画面は Hono の `html` で組み立て、自前のブラウザ用 JavaScript は `src/client/*.client.js` だけ。

## 確かめるコマンド

- `npm run check`: 整形・lint（型情報つき）・型・迂回の検査・未使用・単体テスト（数秒）。作業を終える前に通す。Stop フックも同じものを実行する
- `npm test`: `npm run check` と e2e 31 項目（約 1 分）。PR を出す前に通す
- 単体テスト 1 本: `node --test test/phone.test.ts`。整形を直す: `npm run format`
- 画面で動きを確かめる: `npm run dev:isolated`（http://localhost:8790。ダミーの設定で、確認コードは出力に出る）。止める: `npm run dev:isolated -- --stop`

lint や型の指摘は、抑止コメントや `as` で黙らせずに原因を直す。ルール自体が合わないと考えたら、直さずに止まって理由を伝える。

## 人だけが行う操作

次は permissions で拒否している。必要になったら、何をしてほしいかを人に伝える。

- 実際の秘密の値（リポジトリの外の `~/.config/member-auth/dev.vars`）を読むこと、それを使う起動（`npm run dev`、`wrangler dev`）。以前の置き場所（直下の `.dev.vars`）も拒否したまま
- 本番（Cloudflare）に届く操作: デプロイ（`npm run deploy`、wrangler の `deploy`・`versions`・`rollback`・`triggers`・`preview`）、秘密の登録（`secret`）、認証（`login`・`auth`）、本番の Worker・D1 を消す・戻す（`delete`・`d1 delete`・`d1 time-travel`）、本番のログ（`tail`）、`--remote` の操作。一覧は README「ガードの目的」。これらの語を書いただけのコマンド（コミットの件名など）も止まるので、本文はファイルで渡す

ガードの設定（`package.json`、`tsconfig.json`、`.oxlintrc.json`、`biome.json`、`knip.json`、`.claude/`、`.github/`、`.githooks/`、`scripts/check-bypass.mjs`）とマイグレーションの編集は、その場で人の承認が要る。

## 誤解しやすい点

- `wrangler dev` に `--env-file` を渡すと `.dev.vars` は読まれない。`npm run dev` はこれで `~/.config/member-auth/dev.vars` を渡し、`dev:isolated` と e2e はダミーの設定を渡す
- `*.client.js` は wrangler の `rules` で文字列として取り込まれ、Worker から配信される
- `src/infra/schema.ts` は `scripts/generate-migration.mjs` から Node で直接読まれる
- 相対 import には `.ts` を付ける（Node から `src` を直接読むため）
- 業務ルール（10 分ルール、新しい端末での追加確認、電話番号の付け替え、再送の間隔など）の正本は README の「設計書からの変更点・実装で決めたこと」。変えるのは、Issue にそう書かれているときだけ

## 作業の流れ

1. Status が Todo の Issue に `/issue-start <番号>` で着手する。Todo に動かすのは人で、それが着手の承認
2. Issue の完了条件にあることだけを実装する。1 つの Issue は 1 つの PR で終える（PR の `Closes` で Issue が閉じるので、途中までの PR だと完了条件を満たさないまま閉じてしまう）。分けたいときは、先に PR ごとの sub-issue を作り、それぞれの PR で完了条件を満たせる形にする
3. `npm test` を通し、変えた振る舞いを `verify-member-auth` スキルで実際に動かす
4. `/pr-open` で PR を出し、`/pr-merge` でレビューとマージを行う。人はコードをレビューせず、`/pr-merge` の審査に合格したら Claude がマージする（README「開発の進め方」）。本番へのデプロイは人が行う

運用方針・権限の範囲・秘密の扱い・ツールや依存の採否・外部サービスの設定など、人の判断が要る点は、推測で進めずに聞く。質問は 1 回にまとめ、推奨案を添える。

## 範囲外で見つけた問題

作業中やレビューで見つけた範囲外の問題（以前からのバグを含む）は、その PR では直さない。README「Issue の優先度」の high 以上（critical・high）に当たり、再現か該当するコードで確かめたものは、起票して品質を担保する。middle・low（会員への影響が小さい不具合、書き方の改善、ガードを意図的にすり抜ける書き方）と、確かめられなかった疑い（Priority の案と、足りなかった情報を添える）は起票せず、1 行で残す（作業中に見つけたものは PR の Scope に、`/pr-merge` の審査で見つけたものは PR コメントに）。

起票の前に `gh issue list --state open --search "<語>"` で重複を探し、あればその Issue にコメントを足す。起票したら `node scripts/project-status.mjs <番号> <critical か high>` で Priority を付け、本文の先頭に見つけた経緯と、この作業が持ち込んだか以前からかを書く。Status は Backlog のままにする（Priority を見直して Todo に動かすのは人）。

ガード（lint、permissions、フック、マージの関門）は、うっかりを止める柵として置いている。柵を迂回しない。抜け道は、事故で書いてしまう形のときだけ問題として扱う（README「ガードの目的」）。

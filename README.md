# 会員ログイン・マイページ基盤

設計書「会員ログイン・マイページ基盤 設計書」に沿った実装です。Cloudflare Workers と D1 の上で動き、画面はサーバー側で HTML を作ります。

## できること

| 機能 | 内容 |
| --- | --- |
| ログイン・会員登録 | LINE・Google・メールアドレス（6桁のコード）。初めての方はそのまま会員登録 |
| 会員登録 | LINE・Google・メールアドレスのどれで始めても、お名前（姓・名とその読みのセイ・メイ）・メールアドレス・電話番号を必須にし、そろって確かめられた時点で会員を作る。メールアドレスを確かめていなければ（LINE など）メールのコードを入力する。電話番号は連絡先で、確認コードでは確かめない（`docs/rules.md` の「会員登録の流れ」） |
| 顔・指紋でログイン | パスキー（WebAuthn）。マイページで登録し、ログイン画面で使う |
| マイページ | お客さま情報、ログイン方法の追加・解除、パスキーの削除、ログイン中の端末、ほかの端末のログアウト、退会 |
| 新しい端末からのログイン通知 | 初めての端末・ブラウザでログインすると、確認済みのメールアドレスに通知（リンクなし）。マイページにも7日間表示 |
| 重要操作の前の本人確認 | ログインから10分を過ぎると、ログイン方法の追加・解除、パスキーの追加・削除、メールアドレスの変更、退会の前にもう一度ログインしてもらう |
| サービス管理者の画面 | 会員とは別のアカウントで `/admin` にパスキーでログインし、管理者の招待・停止、事業者の登録、会員の検索と連絡先の修正（メールアドレスの書き換え・電話番号の解除）、操作の記録の確認ができる |

使っているもの：Hono 5、Better Auth 1.7（`@better-auth/passkey`、email-otp）、Cloudflare D1、Amazon SES かレンタルサーバーなどの SMTP（メール送信。どちらか一方を設定で選ぶ）、Cloudflare Turnstile（任意）。

## ふだん使うコマンド

| いつ | コマンド | すること |
| --- | --- | --- |
| 最初に1回（`package.json` が変わったときも） | `npm install` | 使うパッケージを入れる。`package.json` の `allowScripts` に載っていないパッケージがインストール時のスクリプトを持つと、どれも動かさずに止まる（人が許すか断るかを決めて書いてから入れ直す。`docs/setup.md` の「インストール時のスクリプトで止まったとき」） |
| 開発するとき | `npm run dev` | アプリとメール受信箱（Mailpit）を起動する |
| 開発中・コミット前 | `npm run check:fast` | 整形・lint・型・秘密情報を確認する。Stop フックでも実行する |
| 単体テストを個別に実行するとき | `npm run test:unit -- test/mutation.test.ts` | 指定したファイルを実行する |
| 全単体テストを実行するとき | `npm run check` | 静的検査・単体テスト・カバレッジを確認する |
| 変更を確かめるとき | `npm test` | 整形・lint・型・単体テストと通しの確認（`docs/setup.md` の「確認」） |
| PR をマージする前 | `npm run verify` | PR のブランチで `npm test` と secretlint を行い、合格を最新のコミットに `local-test` として記録する（`docs/dev-process.md` の「`main` を守っているものと、その限界」） |

PR の `decisions` ジョブで重要な判定に変異を当てます。手元では `node scripts/measure-decisions.mjs` で同じ検査ができます。日曜 3:17（日本時間）の週次と手動の `mutation` は、同じ範囲をテストの逆順で測ります。前回の結果や変更量に関係なく、1回で重要判定の全体を確認します。周辺を含む変更行の調査には、コミット後に `npm run mutation` が使えます。範囲と限界は `docs/upkeep.md` にあります。

## main の検査が失敗したとき

`main` の ci（検査の ci ジョブと、記録を照合する audit ジョブ）や週次の変異テストの失敗には、GitHub からのメールのほか、AI エージェントが `/issue-run` の最初で、Claude Code が週 1 回の定期の起動で気づいて起票します（#226）。人がすることは、その Issue の Priority を見て Todo に動かし、`/issue-run <番号>` を打つことだけです。`main` の ci が失敗している間は、AI エージェントは次の Issue に進まず、デプロイも止まります（`docs/production.md`）。PR の変異計測に失敗するとマージできません。週次の失敗は起票して追跡します。

| 失敗したもの | AI エージェントが行う直し方 |
| --- | --- |
| ci ジョブ | 原因を直す PR をマージする。ネットワークなどの一時的な失敗なら流し直す |
| audit ジョブ | 照合で止まったマージの差分を審査し直し、直す変更があれば PR にする。次のマージの audit が成功すれば、`main` は戻る |
| 変異テスト | 生き残りにテストを足し、マージしたら手動実行で流し直す。時間切れ・取り消しも流し直す |

## AI からのマージ

AI エージェントは `node kit/merge.mjs <PR番号> <審査した40桁のSHA>` でマージします（手順は `/pr-merge` のスキル。指示は `AGENTS.md`）。Codex CLI と Copilot CLI でフックを効かせる最初の準備（信頼）は `docs/setup.md` にあります。直接マージの禁止はフックが有効な端末だけで働きます。GitHub の画面などからの操作で守れる範囲と限界は、`docs/dev-process.md` の「`main` を守っているものと、その限界」に書いています。

## ほかのプロジェクトの開発環境を整える

このリポジトリの開発環境をもとに、ほかのプロジェクトの開発環境を整える（初回の導入・再実行・版の更新と、移植先にもともとある AI 開発環境との重なりの整理）ときは、直下の `PORTING.md` の手順に従います。移植先で動く AI エージェントも、ここから辿ります。依頼の言い方によらず、最初は調べて計画を出し、人の承認まで移植先を変えません。

## 文書

| 文書 | 内容 |
| --- | --- |
| `docs/setup.md` | ローカルで動かす（最初の準備、秘密の値の置き場所、同じネットワークの端末から開く、パスキー）と、変更の確かめ方（`npm test`・`npm run check`）、マイグレーションの足し方 |
| `docs/rules.md` | 業務ルールの正本（会員登録の流れ、設計書からの変更点・実装で決めたこと） |
| `docs/security.md` | 画面と URL、登録・認証の守り（ルートごとの値・メール・ログ・Cookie、`/api/auth` で開いている API、観点ごとの守りとテスト、残る危険） |
| `docs/security-admin.md` | サービス管理者の画面と URL、守り（ルートごとの値・メール・ログ・Cookie） |
| `docs/security-staff.md` | 事業者スタッフの画面と URL、守り（ルートごとの値・メール・ログ・Cookie） |
| `docs/production.md` | 本番環境に出す手順（人だけが行う）と運用メモ（お問い合わせを受けたときの手順） |
| `docs/code-alerts.md` | 確認コードの送信と照合の計測（Workers Analytics Engine）と、公開前に人が作る異常の通知 |
| `docs/login-monitor.md` | ログイン画面の外形監視（`monitor/`）の導入の判断、設定、受入試験と停止 |
| `docs/public-guide.md` | 認証から独立した公開案内（`guide/`）の原稿の確認と反映 |
| `docs/dev-process.md` | 開発の進め方（人と AI エージェントの分担、`main` と秘密の値の守りとその限界、ガードの目的、Issue の優先度）。ほかのプロジェクトへも写す |
| `PORTING.md` | ほかのプロジェクトの開発環境を、このリポジトリをもとに整える手順（前提、移植元の版、調査、計画と承認、導入と重なりの整理、更新）と、書き出しの仕組み（`kit/export.mjs`、`kit/manifest.json`）。書き出さない |
| `docs/upkeep.md` | 開発の仕組みの手入れ（計測と振り返り、週 1 回の定期の起動）。ほかのプロジェクトへは、選んだときだけ写す |
| `docs/sandbox.md` | 無人実行の隔離環境（Docker のコンテナで AI エージェントに確認なしで Issue を進めさせる。渡すもの、使い方、限界）。ほかのプロジェクトへは、選んだときだけ写す |
| `docs/dependency-review.md` | 依存の更新の PR を審査するときの、このリポジトリに固有の観点 |
| `AGENTS.md`、`.agents/`、`.claude/`、`.codex/` | AI エージェントへの指示（`AGENTS.md`、`.claude/rules/`）、権限とフック（`.claude/settings.json`、`.claude/hooks/`。Codex からフックを呼ぶ設定は `.codex/hooks.json`）、作業手順のスキル（`.agents/skills/`。`.claude/skills` はそこを指すリンク）、審査役（`.claude/agents/`） |

## ファイル構成

ここには場所ごとの役割だけを書きます（ファイルごとの説明はコードにあります）。

| 場所 | 内容 |
| --- | --- |
| `src/index.ts`、`src/app.ts`、`src/config.ts` | Workers の入口（環境変数の検査、定期処理）、アプリの合成（セキュリティヘッダー、他サイトからのフォーム送信の拒否、会員登録が済むまでの転送、各機能のルート）、環境変数の検査 |
| `src/features/` | 機能ごとのルート（`routes.ts`）と、その機能だけの画面（`views.ts`） |
| `src/http/` | 画面の処理の共通部品（ログイン中の会員、10分ルールの入口、確認コードの送信、Cookie、共通の HTML と CSS） |
| `src/usecases/` | 複数の外部をまたぐ手順（外部は引数の関数で受け取る） |
| `src/domain/` | 業務の規則と型（外部に依存しない） |
| `src/infra/` | 外部との接続（Better Auth の設定、D1 の読み書き、メールの送信、Turnstile） |
| `src/client/` | 自前のブラウザ用 JavaScript（Worker から配信する） |
| `migrations/` | D1 のマイグレーション |
| `scripts/` | このアプリの開発の道具（`npm run dev`・`dev:isolated`・e2e の起動・マイグレーションの生成） |
| `kit/`、`kit.config.json` | 言語を問わない開発の仕組み（手元の確かめ `npm run verify`、審査の入力と合格の記録、Codex での審査、マージの関門の判定、Project の操作、文書と抑止の検査、週 1 回の定期の起動、ほかのプロジェクトへの書き出し（`kit/manifest.json`）。Node.js と TypeScript 向けの設定の基本は `kit/node/`）と、このリポジトリに固有の値（Project、コマンド、依存のファイル、セキュリティの審査が要るパス、文書）。`kit/` は Node の標準のモジュールだけで動く |
| `guide/`、`monitor/` | 公開案内の見本と設定（`docs/public-guide.md`）、ログイン画面の外形監視（`docs/login-monitor.md`） |
| `test/` | 単体テスト（`node --test`） |
| `e2e/` | 通しの確認（`npm test`）の項目と、その準備・部品（読む順は `scripts/e2e.mjs`） |
| `.githooks/`、`.github/` | コミット前の確認と `main` への直接 push の拒否、CI・Dependabot・Issue と PR のテンプレート |
| `wrangler.jsonc`、`dev.vars.example`、`compose.yaml` | Workers の設定、開発用の秘密の値の見本、メール受信箱（Mailpit） |
| `package.json`、`.npmrc`、`.nvmrc` | 依存とコマンド、依存の入れ方、Node.js の版 |
| `tsconfig.json`、`biome.json`、`.oxlintrc.json`、`knip.json`、`kit.mutants.json` | 型・整形・lint・未使用の検査の設定と、残してよい変異の記録 |
| `.worktreeinclude` | 新しい作業ツリーに写す、git に入らないファイル |

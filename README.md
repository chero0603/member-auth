# 会員ログイン・マイページ基盤

設計書「会員ログイン・マイページ基盤 設計書」に沿った実装です。Cloudflare Workers と D1 の上で動き、画面はサーバー側で HTML を作ります。

## できること

| 機能 | 内容 |
| --- | --- |
| ログイン・会員登録 | LINE・Google・メールアドレス（6桁のコード）。初めての方はそのまま会員登録 |
| 会員登録 | LINE・Google・メールアドレスのどれで始めても、お名前（姓・名とその読みのセイ・メイ）・メールアドレス・電話番号を必須にし、そろって確かめられた時点で会員を作る。メールアドレスを確かめていなければ（LINE など）メールのコードを入力する。電話番号は連絡先で、確認コードでは確かめない（下の「会員登録の流れ」） |
| 顔・指紋でログイン | パスキー（WebAuthn）。マイページで登録し、ログイン画面で使う |
| マイページ | お客さま情報、ログイン方法の追加・解除、パスキーの削除、ログイン中の端末、ほかの端末のログアウト、退会 |
| 新しい端末からのログイン通知 | 初めての端末・ブラウザでログインすると、確認済みのメールアドレスに通知（リンクなし）。マイページにも7日間表示 |
| 重要操作の前の本人確認 | ログインから10分を過ぎると、ログイン方法の追加・解除、パスキーの追加・削除、メールアドレスの変更、退会の前にもう一度ログインしてもらう |

使っているもの：Hono 5、Better Auth 1.7（`@better-auth/passkey`、email-otp）、Cloudflare D1、Amazon SES かレンタルサーバーなどの SMTP（メール送信。どちらか一方を設定で選ぶ）、Cloudflare Turnstile（任意）。

## 会員登録の流れ

どの方法で始めても、本人を確かめたあとは会員を作らずに新規登録の画面（`/signup`）へ進み、必須の情報がそろって確かめられた時点で、会員とログイン方法とログイン状態をまとめて作ります（下の「設計書からの変更点」）。すでに会員の方は、今までどおりそのままログインします。確認コードはメールアドレスにだけ送ります。

| 始め方 | 1. 本人の確認 | 2. 入力（`/signup`） | 3. 確認コード（`/signup/verify`） | 会員を作る時点 |
| --- | --- | --- | --- | --- |
| メールアドレス | ログインコード | お名前・セイ・メイ・電話番号 | なし | 入力を送ったとき |
| Google | Google | お名前（Google のお名前を下書きとして入れる）・セイ・メイ・電話番号 | なし | 入力を送ったとき |
| LINE | LINE | お名前・セイ・メイ・メールアドレス・電話番号 | メールのコード | コードを確かめたとき |

Google がメールアドレスを確認済みと返さなかったときは、LINE と同じくメールアドレスを入力してコードで確かめます。すでにいる会員で足りない項目があるとき（以前に作られた会員で電話番号やセイ・メイが無いなど）は、ログインのあとに `/onboarding` で足りない項目だけを入力してもらい、済むまでマイページなどは開けません。

- 入力の手間を減らすため、ブラウザの自動入力（`autocomplete`）に対応しています。セイ・メイは、ひらがなや半角カナで入力しても全角カタカナに直します。
- 入力欄ごとに「必須」と書き方の例を出します。欄を離れたとき（何か入力したときだけ）に、全角・ハイフン・ひらがななどを直してから確かめ、誤りをその欄のそばに出し、直すとすぐ消します。送ったときは、ページの上の一覧（各欄へのリンク）と各欄のそばの両方に誤りを出します。ブラウザ標準の検査は使わず、JavaScript が無くても、サーバーが同じ規則（`src/domain/fields.ts`）で確かめて同じ文を出します（GOV.UK Design System・Baymard Institute の調査に合わせた。#91）。
- 電話番号はハイフンなしの 11 桁で登録します（ハイフン・空白・全角数字・`+81` を入れても取り除きます）。
- 途中でやめても会員は残りません。本人を確かめた情報は登録の途中の情報として1時間だけ持ち、過ぎたら、ログイン画面でもう一度始めるよう案内します。「登録をやめる」でも消えます。
- 入力の誤りはまとめて1回で知らせます。入力を直して送り直したとき、送り先が同じで、前のコードがまだ使えるなら送り直しません（送ってから4分以内）。
- LINE などで入力したメールアドレスがほかの会員のものでも、画面では知らせず、ほかのアドレスと同じく「コードを送りました」と出します（会員かどうかを分からないようにするため）。そのアドレスにはコードの代わりに、ログインしてからマイページで追加するよう案内するお知らせ（リンクなし）を送ります。お知らせは確認コードと同じ送信の回数制限に数えます。
- 電話番号がほかの会員に登録されているときは、入力の画面で知らせ、登録しません（下の「設計書からの変更点」）。
- 登録が済んだあとの変更は、マイページから行います（`/email/change`・`/phone/change`・`/profile`。本人確認つき）。

## ローカルで動かす

Node.js 26（リポジトリの `.nvmrc`。CI も同じ版）と Docker Desktop（メール受信用の Mailpit を動かすため）が必要です。Docker を使わない方法は「Docker を使わない場合」を見てください。Mac と WSL2（Windows の Ubuntu）で開発できます。

#### 最初の準備（PC ごとに 1 回）

git に入らないものを、PC ごとに用意します。

| 用意するもの | Mac | WSL2（Ubuntu） |
| --- | --- | --- |
| Node.js 26 | nvm などで、リポジトリの直下で `nvm install`（`.nvmrc` の版を入れる）。別の版を使うプロジェクトと行き来するときは、ここで `nvm use` | Mac と同じ |
| パッケージとフック | `npm install`。`prepare` が `core.hooksPath` を `.githooks` にする（忘れると、コミット前の検査と `main` への直接の push の拒否が効かない） | Mac と同じ |
| gh CLI | `brew install gh` で入れ、`gh auth login` のあと `gh auth refresh -s project`（`repo`・`project` のスコープ。Issue と Project を Claude Code が扱うため） | 公式の手順（https://cli.github.com ）で apt から入れ、あとは Mac と同じ |
| Docker Desktop | Docker Desktop for Mac（`npm run dev` の Mailpit。無ければ `npm run dev:nodocker`） | Windows 側に Docker Desktop を入れ、設定の WSL integration で使う Ubuntu を有効にする |
| 実際の秘密の値 | `~/.config/member-auth/dev.vars`（下の「秘密の値の置き場所」）。git やチャットを通さず、安全な経路で移す | Mac と同じ（WSL2 のホームの下に置く） |
| Playwright の Chromium | `npm test` が最初に自動で入れる | Mac と同じ。起動しないときは、OS のライブラリを入れる（下の「確認」） |

Node のコマンドは `src` の `.ts` を直接読みます（単体テスト、`npm run dev`、マイグレーションの生成）。`.nvmrc` の版を使ってください。22.18 未満（23 系は 23.6 未満）の Node では `.ts` を読めず、動きません。`npm run verify` は、Node のメジャー版が `.nvmrc` と違うと、始めずに止まります（マージの前の確かめを、CI と同じ版で行うため）。

ふだん使うコマンドは次の3つです。

| いつ | コマンド | すること |
| --- | --- | --- |
| 最初に1回（`package.json` が変わったときも） | `npm install` | 使うパッケージを入れる |
| 開発するとき | `npm run dev` | アプリとメール受信箱（Mailpit）を起動する |
| 変更を確かめるとき | `npm test` | 整形・lint・型・単体テストと通しの確認（下の「確認」） |
| PR をマージする前 | `npm run verify` | PR のブランチで `npm test` と secretlint を行い、合格を最新のコミットに `local-test` として記録する（下の「`main` を守っているものと、その限界」） |

```bash
npm install
```

```bash
npm run dev
```

`npm run dev`（`scripts/dev.mjs`）は、次の順に行います。

1. 実際の秘密の値のファイル（`~/.config/member-auth/dev.vars`。下の「秘密の値の置き場所」）がなければ `dev.vars.example` から作る（`BETTER_AUTH_SECRET` も自動で生成）。リポジトリの直下に以前の `.dev.vars` など（`.dev.vars.<env>`・`.env`・`.env.<env>`）が残っていれば、移し方を表示して止まる
2. Mailpit のコンテナを起動する（`compose.yaml`。`MAIL_TRANSPORT=mailpit` のとき）
3. ローカル D1 にマイグレーションを適用する（適用済みなら何もしない）
4. 開く URL を表示し、秘密の値のファイルを `wrangler dev --env-file` で渡してアプリを起動する

以前の秘密の値のファイルを使い回していて、あとから増えた設定がないときや、メールが Mailpit に届かない設定（`console`）のときは、起動時に「⚠」で知らせます。`console` で `BASE_URL` が localhost でないときは、送信方法が off になり、メールでのログインの機能が出ないことを知らせます。表示に従って `~/.config/member-auth/dev.vars` を直し、起動し直してください。

- アプリ：http://localhost:8787
- 届いたメール（ログインコード・新しい端末の通知など）：http://localhost:8025

#### 秘密の値の置き場所

実際の秘密の値（LINE・Google・SES などの鍵と `BETTER_AUTH_SECRET`）は、リポジトリの外の `~/.config/member-auth/dev.vars` に置きます。リポジトリの中（Claude Code の作業ディレクトリ）に置くと、作業ディレクトリを走査する道具（検索、整形、secretlint など）がうっかり読んでしまうためです。同じユーザーで動くコードからは今も読めるので、守りの限界は下の「秘密の値とガードの設定を守っているものと、その限界」を見てください。`npm run dev` はこのファイルを `--env-file` で渡すので、wrangler はリポジトリの直下の `.dev.vars` を読みません。

以前の置き場所（リポジトリの直下の `.dev.vars`）から移すときは、PC ごとに 1 回、次を実行します（Mac・WSL2 のシェル）。直下に `.dev.vars`・`.dev.vars.<env>`・`.env` などが残っていると、`npm run dev` は移し方を表示して止まります。

```bash
mkdir -p ~/.config/member-auth && chmod 700 ~/.config/member-auth
mv .dev.vars ~/.config/member-auth/dev.vars && chmod 600 ~/.config/member-auth/dev.vars
```

ほかの PC で使うときも、git やチャットを通さず、安全な経路で同じ場所に置きます。

wrangler は、このファイルの値の `$NAME`・`${NAME}` を展開し、`\$` を `$` にします（以前の `.dev.vars` は書いたとおりに渡していました）。値に `$` が入っているときは `$` の前に `\` を付け（`\$`）、`\$` が入っているときは `\\$` と書きます。`npm run dev` は、wrangler が値を変える形の設定の名前を、値は出さずに起動時に「⚠」で知らせます。環境変数 `CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV=false` があると wrangler はこのファイルを渡さないので、`npm run dev` は起動しません。

見本の `dev.vars.example`（リポジトリの直下）には、秘密の値は入れません。Claude Code の permissions は `.dev.vars`・`.dev.vars.<env>` を読ませないよう `.dev.vars` で始まる名前を広く拒否しているので、見本はその外の名前にして、環境変数を足すときは Claude Code が見本も直します（直し忘れは `test/dev-vars-example.test.ts` が `npm run check` で止める）。

#### iPhone など、同じネットワークの端末から開く

`npm run dev` はアプリを同じネットワーク（Wi-Fi・有線）の端末からも開けるように起動し、起動時に URL を表示します。

```text
  Mac      : http://localhost:8787
  iPhone 等: http://<Mac の名前>.local:8787
           : http://192.168.x.x:8787
```

iPhone の Safari で `.local` か IP アドレスの URL を開きます（`localhost` はその端末自身を指すため、iPhone では使えません）。`BASE_URL` は `http://localhost:8787` のままでかまいません。`BASE_URL` が localhost のとき（ローカル開発）に限り、LAN 内のアドレス（プライベート IP と `*.local`）で来たリクエストはそのアドレスを `BASE_URL` として扱います（`src/dev-origin.ts`。本番では働きません）。

WSL2 では、既定のネットワーク（NAT）のままだと、表示される IP アドレスは WSL の中のもので、`.local` の名前（Windows のコンピューター名）で開いても WSL まで転送されないので、iPhone からは届きません。WSL2 で iPhone から試すときは、Windows 側の `.wslconfig` で `networkingMode=mirrored` にする（Windows 11。Windows のファイアウォールの許可も要ることがあります）か、下の「パスキーを試す」の HTTPS のトンネルを使います。Mailpit（http://localhost:8025）とアプリの `localhost` は、Windows のブラウザからも開けます。

- メールのコードでのログイン・マイページなどは iPhone でもそのまま使えます。コードは Mac で http://localhost:8025 を開いて確認します（Mailpit はこの PC からだけ開けるようにしています）。
- **パスキー**は HTTPS か `localhost` でしか動かないため、iPhone の http では使えません。下の「パスキーを試す」のトンネルを使います。
- **LINE・Google** は、コールバック URL に LAN のアドレスを登録できないため、Mac の `localhost` で確かめます。
- 同じネットワークのほかの人からも開ける状態になります。公共の Wi-Fi などでは使わないでください。

メールは外部へは送られず、宛先が実在しないアドレスでも Mailpit の受信箱に届きます。料金はかかりません。Mailpit はアプリを止めても動き続けます。止めるときは次のコマンドを実行します（受信したメールは消えます）。

```bash
npm run mail:stop
```

LINE・Google は、`~/.config/member-auth/dev.vars` に実際のチャネル・クライアントを入れ、コールバック URL に `http://localhost:8787/api/auth/callback/line`（google）を登録すると試せます。

#### Docker を使わない場合

```bash
npm run dev:nodocker
```

Mailpit を起動せず、ログインコード・通知メールの本文をターミナルに出します（`BASE_URL` が localhost のときだけ有効。iPhone から開いた場合も同じくターミナルに出ます）。

#### 実際の秘密の値を使わずに動かす

```bash
npm run dev:isolated
```

実際の秘密の値（`~/.config/member-auth/dev.vars`）を読まず、ダミーの設定でアプリを起動します（http://localhost:8790 。保存先は `.wrangler/isolated`）。メールは送らず、ログインコードはターミナルに出ます。LINE・Google はダミー値なので、ボタンは出ますがログインはできません。AI エージェント（Claude Code）に動作を確かめさせるときは、こちらを使います。止めるときは `npm run dev:isolated -- --stop` です。

#### パスキーを試す

1. メールアドレスなどでログインし、マイページの「顔・指紋でログインできるようにする」で登録します。PC の Windows Hello（顔・指紋・PIN）や Mac の Touch ID がそのまま使えます。
2. ログアウトし、ログイン画面の「顔・指紋でログイン」を押します。

ログイン画面で QR コードが出るのは、その PC にこのサイトのパスキーがないときです。この QR はスマートフォンの標準カメラで読むもので、Google Authenticator などの認証アプリでは読めません（読むと失敗します）。また、`localhost` で作ったパスキーは `localhost` でしか使えません。スマートフォンで試すときは、HTTPS のトンネル（例：`cloudflared tunnel --url http://localhost:8787`）を使い、`~/.config/member-auth/dev.vars` の `BASE_URL` を発行された `https://…` の URL にしてアプリを起動し直します。トンネルの URL は起動のたびに変わり、変わると登録済みのパスキーは使えなくなります。

### 確認

```bash
npm test
```

最初に `npm run check`（下の表）を行い、そのあと別ポート（8788）と別の保存先（`.wrangler/e2e`）で `wrangler dev` を起動し、`scripts/e2e.mjs` の項目を順に確かめます。ふだんの `npm run dev` のデータには触れないので、起動したままでも実行できます。実際の秘密の値（`~/.config/member-auth/dev.vars`）は使わず、ダミーの設定で動かします。

`npm run check` は次の順に確かめ、1 つでも失敗したら止まります。コミットの前（`.githooks/pre-commit`）と CI でも同じものが動きます。

| 順 | 確かめること | ツール・設定 |
| --- | --- | --- |
| 1 | 整形 | Biome（`biome.json`）。直すときは `npm run format` |
| 2 | lint（型情報を使うものを含む） | oxlint（`.oxlintrc.json`） |
| 3 | 型 | `tsc`（`tsconfig.json`、単体テストは `test/tsconfig.json`） |
| 4 | チェックの迂回（抑止コメント、テストの `.only`・`.skip`） | `scripts/check-bypass.mjs` |
| 5 | Claude Code 向けの文書（文字数の上限、実在しないパス、スキルとエージェントの frontmatter） | `scripts/check-docs.mjs` |
| 6 | 当て済みのマイグレーション（`origin/main` にあるもの）を変えていないこと。直すときは新しいファイルを足す | `scripts/check-migrations.mjs` |
| 7 | 使われていないファイル・export・依存 | knip（`knip.json`） |
| 8 | 単体テスト | `node --test`（`test/**/*.test.ts`） |

単体テストを 1 つだけ動かすときは `node --test test/phone.test.ts` のようにファイルを指定します。

パスキーの確認に使う Chromium（Playwright）は、最初の1回だけ自動でダウンロードします（約300MB。保存先は `~/.cache/ms-playwright` で、ほかのプロジェクトと共有されます）。Linux で Chromium が起動しないときは、OS のライブラリが足りていません。エラーに表示されるコマンド（`sudo npx playwright install-deps chromium`）を一度だけ実行してください。

確認する項目は、`scripts/e2e.mjs` の `step` の見出しです（`grep "await step(" scripts/e2e.mjs` で一覧できます）。

## 本番環境に出す

Cloudflare にログインが要る本番の操作（D1 の作成、秘密の登録、デプロイ、`--remote` の操作）は人だけが行います（Claude Code は permissions で `wrangler login`・`wrangler auth` と、デプロイ・秘密の登録・本番の Worker と D1 を消す・戻す操作・本番のログ・`--remote` を拒否されている。一覧は「ガードの目的」）。Cloudflare の認証情報は、Claude Code が動く端末にふだんは置きません。本番の操作の前に `npx wrangler login` し、終わったら必ず `npx wrangler logout` して、`npx wrangler whoami` で消えたことを確かめます。ログインしているあいだは、認証情報を Claude Code と同じユーザーの権限で読めます。Cloudflare（wrangler と、ブラウザのダッシュボード）にログインする前に、Claude Code のセッションと、常駐する Claude の作業（Orca の作業者、PR を見張る作業、`/loop` など）を終了しておきます。Claude Code の作業に戻るのは、「7. ログアウトする」が終わってからです。

以前に `wrangler login` したままの PC では、一度だけ、下の「7. ログアウトする」を行います。

初回だけ 1〜7 を行います。ログインしているあいだを短くするため、ログインが要らない 2（`wrangler.jsonc` の編集）と 4（外部サービスの設定）は、ログアウトしているあいだに行います。2回目からは、Claude Code を終了してから、次の 2 つを行い、最後に「7. ログアウトする」をすべて行います（`npm run deploy` は D1 のマイグレーションを適用してからデプロイします。`wrangler login` の同意でブラウザのダッシュボードにもログインするので、7 の 1 も毎回行う）。

```bash
npx wrangler login
```

```bash
npm run deploy
```

### 1. Cloudflare にログインし、D1 を作る

```bash
npx wrangler login
```

```bash
npx wrangler d1 create member-auth
```

出力された `database_id` を控え、ログアウトします（「7. ログアウトする」）。`database_id` は、2 で `wrangler.jsonc` の `d1_databases` に貼ります。

### 2. `wrangler.jsonc` の `vars` を本番の値にする

| 名前 | 内容 |
| --- | --- |
| `APP_NAME` | 画面とメールに出すサービス名 |
| `BASE_URL` | 公開する URL の Origin（例 `https://member.example.jp`）。大文字や末尾の `/` は直して使う。パス・クエリ・`#` を付けると設定の誤り（下のとおり 500 になる） |
| `MAIL_TRANSPORT` | `ses`（Amazon SES）か `smtp`（レンタルサーバーのメールアカウントなど）。空にするとメール機能（メールでのログイン・通知）を止める。必要な値（SES は `SES_REGION` と鍵、SMTP は `SMTP_HOST`・`SMTP_PORT`・`SMTP_USER`・`SMTP_PASSWORD`）が欠けたときも止める。SMTP では、`MAIL_FROM` がアドレスだけの形でない（表示名つきなど）ときや、`SMTP_HOST` がホスト名の形でない（`https://` やポートつきなど）ときも止める |
| `MAIL_FROM` | 送信元アドレス（SES は認証済みのドメインのアドレス、SMTP は送るメールアカウントのアドレス）。SMTP では、差出人の名前に `APP_NAME` を付ける |
| `SES_REGION` | SES のリージョン（既定 `ap-northeast-1`）。`ses` のときだけ使う |
| `SMTP_HOST` | SMTP サーバーのホスト名（`smtp` のときだけ使う）。サーバーの証明書に載っている名前にする（下の「4. 外部サービスの設定」） |
| `SMTP_PORT` | `465`（最初から TLS）か `587`（STARTTLS）。ほかのポートでは送らない（25 番は Cloudflare が止めている。暗号化しないで送るのは、送り先がこの PC（`localhost`・`127.0.0.1`）のときだけ） |
| `TURNSTILE_SITE_KEY` | Turnstile を使う場合のサイトキー。空なら使わない |
| `SUPPORT_URL` | お問い合わせ先（`https:` のページか `mailto:` のアドレス）。設定すると、案内のページ（`/help/recovery`）と、電話番号がほかの会員のものだと知らせる案内に、お問い合わせ先のリンクを出す。空や、ほかの形（`http:`・`javascript:` など）は設定なしとして扱い、お問い合わせの案内を出さない（今は空。値が決まったら設定する） |
| `TERMS_URL`、`PRIVACY_URL` | 利用規約・プライバシーポリシーの URL。ログイン画面に「ログインすると…に同意したものとみなします」と表示する。空なら表示しない |

`APP_NAME`・`BASE_URL`・`BETTER_AUTH_SECRET`（手順 3）が無いか誤っていると、すべての画面がエラー（500）になり、ログに項目名が出ます（`src/config.ts`）。ほかの項目は、空や文字列以外の値なら設定なしとして扱います。

独自ドメインで公開する場合は、`wrangler.jsonc` に `"routes": [{ "pattern": "member.example.jp", "custom_domain": true }]` を足します。パスキーは `BASE_URL` のホスト名に結び付くため、公開後にドメインを変えると登録済みのパスキーが使えなくなります。

### 3. 秘密の値を登録する

4（外部サービスの設定。`wrangler login` は要らない）を先に済ませておき、3・5・6 は、改めて `npx wrangler login` してから続けて行います。6 が終わったら「7. ログアウトする」を行います。

次のコマンドを1つずつ実行し、聞かれたら値を入力します。使わない機能の値は登録しなくてかまいません（LINE を登録しなければ LINE のボタンは出ません）。

```bash
npx wrangler secret put BETTER_AUTH_SECRET
```

```bash
npx wrangler secret put LINE_CHANNEL_ID
```

```bash
npx wrangler secret put LINE_CHANNEL_SECRET
```

```bash
npx wrangler secret put GOOGLE_CLIENT_ID
```

```bash
npx wrangler secret put GOOGLE_CLIENT_SECRET
```

```bash
npx wrangler secret put SES_ACCESS_KEY_ID
```

```bash
npx wrangler secret put SES_SECRET_ACCESS_KEY
```

メールを SMTP で送るときは、SES の 2 つの代わりに次の 2 つを登録します（メールアカウントのユーザー名とパスワード）。

```bash
npx wrangler secret put SMTP_USER
```

```bash
npx wrangler secret put SMTP_PASSWORD
```

```bash
npx wrangler secret put TURNSTILE_SECRET_KEY
```

`BETTER_AUTH_SECRET` は `openssl rand -base64 32` で作った新しい値にし、ローカルの値を使い回さないでください。変えると全員がログアウトされ、保存済みの OAuth トークンも読めなくなります。

### 4. 外部サービスの設定

`wrangler login` は要りません。3 の前に済ませておきます（SES のサンドボックスの解除のように、審査を待つものがあるため）。Turnstile のサイトキーはブラウザの Cloudflare ダッシュボードで作るので、そのあいだも Claude Code は止めておき、終わったらダッシュボードからログアウトします。

- **LINE Developers**：「LINEログイン」チャネルを作り、コールバック URL に `{BASE_URL}/api/auth/callback/line` を登録します。メールアドレスの取得権限の申請は不要です（理由は下の「設計書からの変更点」）。一般の会員が使えるよう、チャネルを「公開済み」にします。
- **Google Cloud**：OAuth クライアント（ウェブアプリケーション）を作り、承認済みのリダイレクト URI に `{BASE_URL}/api/auth/callback/google` を登録します。OAuth 同意画面を「本番環境」にします。
- **Amazon SES**（`MAIL_TRANSPORT=ses`）：送信元ドメインを認証（DKIM）し、サンドボックスを解除します。アクセスキーは `ses:SendEmail` だけを許可した IAM ユーザーで発行します。
- **レンタルサーバーの SMTP**（`MAIL_TRANSPORT=smtp`）：送信に使うメールアカウントを作り（`MAIL_FROM` のアドレス）、次を確かめます。
  - `SMTP_HOST` は、サーバーの証明書に載っているホスト名にします（`sv1234.example-server.jp` のような、契約したサーバーの名前）。独自ドメインの名前（`mail.example.jp` など）では、証明書の検証で失敗することがあります。
  - 送信元ドメインの SPF（と、使えるなら DKIM）を、そのサーバーから送る設定にします。迷惑メールとして扱われにくくするためです。
  - 契約の送信数の上限（1 時間あたりの通数など）を確かめます。上限を超えると確認コードが届かなくなります（SMTP では送り直しません。下の「運用メモ」）。
  - 国外の IP アドレスからの SMTP 認証を制限する設定があれば、外します。Cloudflare から送るので、送信元が国内とは限らず、制限していると送れないことがあります。
- **Cloudflare Turnstile**（任意）：メールアドレスでのログイン画面のボット対策です。使うとその画面だけ外部の JavaScript を読み込みます。

### 5. デプロイ

```bash
npm run deploy
```

### 6. 本番で確かめる

ログイン画面を開き、LINE・Google・メールアドレスでそれぞれ会員登録・ログインできること、マイページでパスキーを登録できることを確かめます。ログは Cloudflare のダッシュボード（Workers & Pages → member-auth → Logs）で見られます。

### 7. ログアウトする

本番の操作（6 を含む）が終わったら、Cloudflare の認証情報を、ブラウザと端末から消します。コマンドはリポジトリの直下で実行します（wrangler はそこの `.env` なども読むため）。

1. ブラウザの Cloudflare ダッシュボード（`wrangler login` の同意、Turnstile、ログを見るときに使った）からログアウトする。ダッシュボードでは本番のすべての操作ができ、ブラウザによっては同じユーザーの権限で Cookie を読めるため
2. wrangler からログアウトする

```bash
npx wrangler logout
```

3. ログインしたままのプロファイルが無いことを確かめる（`wrangler logout` が消すのは既定のプロファイルだけで、`CLOUDFLARE_AUTH_PROFILE` やディレクトリとの対応で、別の名前のプロファイルを使っていることがあるため）。残っていれば `npx wrangler auth delete <名前>` で消し、ディレクトリと対応させていたなら `npx wrangler auth deactivate <ディレクトリ>` で対応も外す

```bash
npx wrangler auth list
```

4. 認証されていないことを確かめる

```bash
npx wrangler whoami
```

3 の `auth list` に何も残っておらず、4 の `whoami` が「認証されていない」（`You are not authenticated`）と出れば、wrangler の認証情報は残っていません（`whoami` が見るのは今使っているプロファイルだけなので、3 と 4 の両方で確かめる）。WSL2 で、Windows 側（PowerShell など）でも `wrangler login` したことがあれば、Windows 側でも同じように確かめます（WSL2 から `/mnt/c/...` を通して読めるため）。すべて確かめてから、Claude Code の作業に戻ります。

`whoami` がまだアカウントを表示するときや、誤りで終わるときは、消えるまで Claude Code の作業に戻らず、次を確かめます。

- 環境変数か `.env` の類（`.env`・`.env.local`・`.env.<env>`・`.env.<env>.local`）に API トークン（`CLOUDFLARE_API_TOKEN`・`CLOUDFLARE_API_KEY` と `CLOUDFLARE_EMAIL`・旧い名前の `CF_API_TOKEN`・`CF_API_KEY`・`CF_EMAIL`）がある。`logout` はこれを消さず、トークンがあるあいだは保存済みのログインも消さない。ファイルなら消し、シェルの設定なら消して端末を開き直してから、もう一度 `logout` と `whoami` を行う
- `logout` がネットワークの誤りなどで途中で失敗した（画面に誤りが出る）。もう一度 `npx wrangler logout` する。何度やっても失敗するときは、`whoami` が表示する認証情報の場所（`Credentials are stored in: …`。Mac・WSL2 や設定で場所が違う）のファイルを人が消す。OS のキーチェーンに置く設定（`npx wrangler auth keyring`）なら、キーチェーンの wrangler の項目も消す。そのあと 3 と 4 で確かめる

## 画面と URL

| URL | 内容 |
| --- | --- |
| `/` | ログイン・会員登録 |
| `/login/email`、`/login/email/code` | メールアドレスでのログイン（会員がいなければ、会員を作らずに `/signup` へ） |
| `/signup`、`/signup/verify`、`/signup/resend`、`/signup/cancel` | 新規登録（必須の情報の入力、メールアドレスの確認コードとその再送、登録をやめる）。会員は、そろって確かめられた時点で作る |
| `/onboarding`、`/onboarding/verify` | すでにいる会員で足りない項目の入力と、メールアドレスの確認コード |
| `/phone/change` | 電話番号の登録・変更（本人確認つき。確認コードは送らない） |
| `/profile` | お名前（セイ・メイを含む）の変更（本人確認つき） |
| `/mypage` | マイページ |
| `/link/{line\|google}`、`/unlink/{line\|google}` | ログイン方法の追加・解除（本人確認つき） |
| `/passkeys/add`、`/passkeys/{id}/delete` | パスキーの登録・削除（本人確認つき） |
| `/email/change` | メールアドレスの登録・変更（本人確認つき） |
| `/account/delete` | 退会（本人確認つき） |
| `/help/recovery` | メールアドレス・電話番号が使えなくなった方への案内（ログインしていなくても開ける。ログイン画面とメールアドレスでのログインの画面からリンク） |
| `/reauth` | 本人確認 |
| `/api/me` | ログイン中の会員の情報（JSON。未ログインは 401）。氏名とその読み（セイ・メイ）・電話番号と、会員登録の手続きが済んでいるか（`onboarded`）を含む。契約などの前に `onboarded` を確かめる |
| `/api/auth/*` | Better Auth（OAuth のコールバック、パスキーなど） |

## ファイル構成

| ファイル | 内容 |
| --- | --- |
| `src/index.ts` | Workers の入口（環境変数の検査、定期処理） |
| `src/app.ts` | アプリの合成。セキュリティヘッダー、他サイトからのフォーム送信の拒否、会員登録が済むまでの転送、各機能のルートをつなぐ。秘密と D1 は、ここで秘密を閉じ込めた関数にして画面の処理に渡す |
| `src/config.ts` | 環境変数の検査。入口で1回だけ行い、秘密を含まない設定と秘密に分ける |
| `src/features/` | 機能ごとのルート（`routes.ts`）と、その機能だけの画面（`views.ts`。共通の画面だけで済む機能には無い）。`login`（LINE・Google でのログインは `routes.ts`、メールアドレスでのログインは `email.ts`、そのフォームだけで使う入力欄は `forms.ts`）、`signup`（新規登録）、`onboarding`（すでにいる会員で足りない項目の入力）、`mypage`、`reauth`（重要な操作の前の本人確認）、`profile`、`link`、`passkeys`、`email-change`、`phone-change`、`account`（退会）、`help`（案内のページ）、`api` |
| `src/http/` | 画面の処理の共通部品。`context.ts`（画面の処理から見える型。秘密と D1 は含まない）、`session.ts`（ログイン中の会員、10分ルールの入口）、`send-code.ts`（確認コードの送信）、`signup.ts`（新規登録の途中の情報と、それを指す Cookie）、`views/`（共通の HTML と CSS。入力欄と誤りの一覧は `views/fields.ts`）など |
| `src/usecases/` | 複数の外部をまたぐ手順。`send-code.ts`（確認コードの送信と回数制限）、`register-phone.ts`（電話番号の登録と通知。ほかの会員の番号は受け付けない）、`taken-check.ts`（ほかの会員のものかを知らせる確認の回数制限）。外部は引数の関数で受け取る |
| `src/domain/` | 業務の規則と型（外部に依存しない）。`member.ts`（会員登録の状態、使えるログイン方法、最後のログイン方法を外せないこと）、`session.ts`（10分ルール）、`throttle.ts`（回数制限の判定。再送の間隔を延ばす）、`mail.ts`（メールの文面）、`phone.ts`（日本の携帯電話番号だけを受け付け、ハイフンなしの 11 桁にそろえる）、`kana.ts`（お名前の読みを全角カタカナにそろえて確かめる）、`fields.ts`（入力欄ごとの整形と誤りの文）、`signup.ts`（新規登録の途中の期限と、会員の作成を止める判定）、`email.ts`、`ua.ts`（端末名・地域名・日時の表示）、`hash.ts`（端末の識別子などを元の値のまま保存しないための SHA-256 と、推測できない乱数） |
| `src/infra/` | 外部との接続。`auth.ts`（Better Auth の設定、10分ルールの確認、新しい端末の判定と通知）、`signup-completion.ts`（新規登録の完了で会員・ログイン方法・セッションをまとめて作る、画面からだけ呼ぶエンドポイント）、`social-signup.ts`（LINE・Google から戻ったときに会員を作らず、確かめた識別子を登録の途中の情報にする）、`mail.ts`（メールの送信。本番は SES か SMTP（`smtp.ts`）、ローカルは Mailpit かターミナル）、`turnstile.ts`、`schema.ts`（会員の氏名・読み・電話番号の列と、追加テーブル `knownDevice`・`throttle` の定義） |
| `src/infra/db/`、`src/infra/store.ts` | D1 の読み書き（SQL はここにだけ書き、行はスキーマで検査して返す）と、それをまとめて画面側に渡すもの |
| `src/client/form.client.js`、`src/client/field-rules.client.js` | 入力欄を離れたときの整形と検査。規則はサーバー（`src/domain/fields.ts`）と同じで、`test/field-rules.test.ts` が同じ入力の表で確かめる |
| `src/client/passkey.client.js` | パスキーのブラウザ側処理（Turnstile を使う場合は、メールアドレスでのログイン画面だけ外部のものも読み込む） |
| `src/client/resend.client.js` | 再送ボタンの残り時間の表示 |
| `migrations/` | D1 のマイグレーション |
| `src/dev-origin.ts` | ローカル開発で、iPhone など同じネットワークの端末から開いたときに `BASE_URL` をそのアドレスに合わせる。`npm run dev` の起動時の、送信方法が `console` のときの案内も作る |
| `src/dev-vars.ts` | `npm run dev` が実際の秘密の値のファイル（`~/.config/member-auth/dev.vars`）を扱うときの判定（リポジトリの直下に残った秘密のファイル、wrangler が値を変える設定） |
| `scripts/dev.mjs` | `npm run dev` の中身（Mailpit・マイグレーション・URL 表示・`wrangler dev` の起動） |
| `scripts/generate-migration.mjs` | Better Auth の設定からマイグレーションを作る（`npm run migration:generate`） |
| `scripts/e2e.mjs` | ローカルでの通し確認（`npm test`） |
| `scripts/check-bypass.mjs` | チェックを迂回する書き方がないか確かめる（`npm run check`） |
| `scripts/check-migrations.mjs` | 当て済みのマイグレーションを変えていないかを確かめる（`npm run check`） |
| `scripts/check-docs.mjs` | Claude Code 向けの文書（`CLAUDE.md`、`.claude/` の Markdown）の文字数の上限、実在しないパス、スキルとエージェントの frontmatter を確かめる（`npm run check`） |
| `scripts/review-input.mjs` | `/pr-merge` の審査で、レビュアーエージェントに渡す差分と要件をファイルに書き出す |
| `test/` | 単体テスト（`node --test`） |
| `.githooks/` | コミット前の確認（`npm run check` と秘密の値の検査）と、`main` への直接 push の拒否。`npm install` で有効になる |
| `.github/workflows/ci.yml` | `main` への push（マージ）と手動のときだけ、きれいな環境で `npm ci`・`npm run check`・秘密の値の検査を行う（PR では動かない。e2e は手元の `npm run verify` で行う） |
| `scripts/project-status.mjs` | Issue の Project での Status と Priority を表示する・動かす（Claude Code のスキルが使う） |
| `CLAUDE.md`、`.claude/` | Claude Code の規約（`CLAUDE.md`、`rules/`）、権限とフック（`settings.json`、`hooks/`）、作業手順のスキル（`skills/`）、レビュアー（`agents/reviewer.md`） |
| `scripts/dev-isolated.mjs` | `npm run dev:isolated` の中身（実際の秘密の値を読まない開発サーバー） |
| `scripts/isolated-env.mjs` | ダミーの設定ファイルを作る（`npm test` と `npm run dev:isolated` が使う） |
| `compose.yaml` | ローカル開発用の Mailpit（`npm run dev` で起動） |

Better Auth のプラグインや `src/infra/schema.ts` を変えたら、`npm run migration:generate` で新しいマイグレーションを作ります。ローカルには `npm run dev` を起動し直すと、本番には `npm run deploy` で適用されます。

## 開発の進め方

人は要件を決め、Claude Code が実装・品質・セキュリティを担います（2026-12-12 に決定、#80）。Claude Code の公式ベストプラクティスを大筋とし、pstack の考え方（実際に動かして確かめる、書いた者が判定しない、規則は文章より構造に入れる）を借りています。

| | 人 | Claude Code |
| --- | --- | --- |
| 要件 | やりたいことを伝え、Issue の完了条件・範囲外と、判断の要る点を決めて承認する | 今の振る舞いを調べ、完了条件ごとに確かめるテストを決めた Issue を書く |
| 実装と品質 | — | テストを先に書いて実装し、PR を出し、審査を通してマージする |
| 見つけた問題 | Backlog の Issue の Priority を見直し、着手するものを Todo にする | critical・high を起票して Backlog に置く |
| 本番と守り | デプロイ、実際の秘密の値、依存の追加（`package.json`・`package-lock.json` の編集）の承認 | ガードの設定の変更とマイグレーションの追加（PR の審査で見る） |

作業は GitHub の Issue と Project（chero0603 の「member-auth」）で管理します。Status は Backlog → Todo → In progress → In review → Done です。

- `/issue-new <やりたいこと>`: Claude Code が Issue の下書きを作り、人が会話で承認すると Todo にして、そのまま着手します。承認したことは Issue のコメントに残ります。
- `/issue-run <Issue 番号>`: 着手から PR、審査、マージまでを、人を待たずに進めます。止まるのは、人の判断が要る点に当たったときと、審査で決着がつかないときだけです。人が Backlog から Todo にした Issue や、止まった Issue の続きにも使います。
- `/pr-merge <PR 番号>`: 審査とマージです。`/issue-run` が続けて行います。Dependabot の PR には、これを直接使います。

審査は 3 つです。レビュアーエージェント（`.claude/agents/reviewer.md`。読み取り専用で、PR の説明を受け取らず、Issue の完了条件と業務ルールに照らす）、組み込みの `/code-review`（正しさ）、組み込みの `/security-review`（`src`・`migrations`・`wrangler.jsonc`・ガードのファイル（下の「ガードの目的」）を変えた PR だけ）です。マージを止めるのは、レビュアーエージェントの止める指摘（書いた側は絞り込まない）と、`/code-review`・`/security-review` の指摘のうち PR が持ち込んだ実際の不具合・脆弱性・秘密や個人情報の漏れ・業務ルール違反・完了条件の未達（確かめるテストが無いことを含む）だけで、それ以外の指摘は扱いません。直したあとの 2 回目は、前の回から変えたところだけをレビュアーエージェントで確かめ、それでも直らなければ人に判断を求めます（往復を増やさないため。#74）。

Claude Code がマージするときは、マージの関門（`.claude/hooks/merge-gate.mjs`）が、レビューしたコミットで手元の確かめ（`local-test`。`npm run verify` が記録する）とエージェントレビュー（`agent-review`）の両方が合格していること、`local-test` を確かめたときの `main` が今の `main` と同じことを確かめます。関門は柵で、抜けられる場合があります（下の「`main` を守っているものと、その限界」）。

Dependabot が毎週（月曜の朝）作る依存の更新の PR（`.github/dependabot.yml`）には Issue がありません。公開から 7 日たった版だけを PR にし（公開の直後に取り下げられる版を避けるため。セキュリティ更新は待たずに届く）、npm の minor・patch は 1 つの PR に、メジャー版はパッケージごとの PR に分けます（承認を待つメジャー版が、ほかの更新を止めないように。開いておける PR は 10 まで。2026-12-13 に決定、#115）。`/pr-merge` は、コミットがすべて Dependabot の PR に限って、依存の更新の観点（`.claude/skills/pr-merge/dependency-review.md`）で審査し、合格すれば Claude Code がマージします。メジャー版（0.x はマイナー版）の更新、`allowScripts` に載ったパッケージの版の変更、インストール時のスクリプトを持つパッケージの追加だけは、人の承認を得てからマージします（2026-12-12 に決定、#80）。直すべき点があれば、Dependabot のブランチには手を入れず、人に判断を求めます。

Claude Code 向けの文書（`CLAUDE.md` と `.claude/` の Markdown）が膨らまないように、`npm run check` の `scripts/check-docs.mjs` が、文字数の上限・実在しないパス・スキルの frontmatter を確かめます。規則を足すときは、まず型・lint・テスト・フックで止められないかを考え、文書には Claude がコードから分からないことだけを 1 か所に書きます。上限を上げるときは、PR の説明に理由を書きます（審査で見ます）。

### `main` を守っているものと、その限界

GitHub の ruleset とブランチ保護は使っていません（非公開リポジトリ × Free プランでは使えないため。2026-12-11 に、有料プランにも公開にもせず、手元の仕組みと CI だけで運用すると決めました）。守っているのは次の 5 つです。

| 守り | すること |
| --- | --- |
| pre-push フック（`.githooks/pre-push`） | `main` への直接の push を拒否する。`npm install`（`prepare`）で有効になる |
| permissions の拒否（`.claude/settings.json` の `deny`） | Claude Code が、pre-push フックやコミットのフックを外すオプション・設定（`core.hooksPath`）を使うコマンドと、force push を実行することを拒否する |
| マージの関門（`.claude/hooks/merge-gate.mjs`） | Claude Code が `gh pr merge` を実行する前に、`--squash` と `--match-head-commit <SHA>` を付けた単独のコマンドであること、その SHA が PR の最新コミットであること、そのコミットで `local-test` とエージェントレビュー（`agent-review`）が合格し、`local-test` を確かめたときの `main` が今の `main` と同じことを確かめる（マージで入る中身と、確かめた中身を同じにするため。判定は `src/verify-gate.ts`）。`--match-head-commit` により、確かめた後に push されたコミットは GitHub 側でマージされない。`gh api` からのマージも止める。合格の記録に許可している `gh api repos/chero0603/member-auth/statuses/*` で始まるコマンドは、statuses の後ろが 40 文字の SHA の形だけを通す |
| 手元の確かめ（`npm run verify`。`scripts/verify.mjs`） | PR のブランチで、未コミットの変更が無いこと、PR の最新のコミットであること、最新の `main` が入っていることを確かめ、`npm test`（e2e を含む）と secretlint を行う。`package-lock.json` のすべてのパッケージが、レジストリの決まった URL（名前と版で決まる）と sha512 の integrity を持つことを確かめる。依存を変えたときは、スクリプトを止めて `npm ci` で入れ直し、`npm audit signatures`（レジストリの署名）を通してから、許したインストール時のスクリプトを `npm rebuild` で動かす。すべて通ったら `local-test` を記録する |
| CI（`.github/workflows/ci.yml`） | GitHub Actions を節約するため、PR では動かさず、`main` への push（マージ）と手動のときだけ、きれいな環境で `npm ci`・`npm run check`・secretlint を行う。e2e は手元の確かめだけで行う（2026-12-12 に決定、#85） |

限界:

- GitHub の画面や、Claude Code を通さない端末からのマージは止められません。`local-test` や審査の合格が無くても、画面からはマージできます。画面でファイルを直接編集して `main` にコミットすることも止められません。
- マージの関門はコマンドの文字列で判定するので、シェルの書き方によっては抜けられます。逆に、関係のないコマンドでも、文字列が当たると止めることがあります（`gh api` とパスの `/merge` が 1 つのコマンドに入っているときなど）。
- `gh api` で `main` を直接書き換える経路は、関門では止めていません。Claude Code の動かし方（`defaultMode`）で変わり、auto mode なら auto mode の判定に、ふだんの動かし方なら、許可していないコマンドのたびに人が確かめることに任せています。
- `agent-review` の合格は、`/pr-merge` の手順で Claude Code 自身が記録します（permissions で `gh api repos/chero0603/member-auth/statuses/*` を許可しています）。レビューを経ずに記録しても止める仕組みは無く、手順を守ることに頼っています。この許可の `*` は、パスの `..` やその符号化（`%2e`・`%2f`）で statuses 以外の API（refs など）にも当たります。そのため関門は、この許可で始まるコマンドのうち、statuses の後ろが 40 文字の SHA で、その後に空白か終わりが続く形だけを通します（2026-12-12 に、`statuses/../commits/main` が `commits/main` に届くこと、関門で止まることを確かめました。#38）。
- `local-test` は、`agent-review` と同じく手元で記録します。GitHub Actions が記録していた以前の `ci` と違い、記録の API を呼べば偽れます。Claude Code が `gh api` で直接 `local-test` を記録するコマンドは関門が止め、記録するのは `npm run verify` の子プロセスだけにしています（文字列の照合なので、書き方によっては抜けられます）。判定（`src/verify-gate.ts`）と記録するスクリプト（`scripts/verify.mjs`）は、Claude Code が人の承認なしに編集できます。変えた PR は審査（レビュアーエージェント・`/code-review`・`/security-review`）で見ます（2026-12-13 に、依存のファイルのほかは編集の承認を外すと決定、#98）。Dependabot の PR は、新しい依存を承認の前に手元で動かさないよう、依存の審査（と要るときの人の承認）の後に `npm run verify` を行います。手元の環境だけで通る失敗（入れ直していない依存など）は、マージの後の `main` の CI で見つけます。`main` の CI が赤になったら、次の作業より先に直します（`/issue-run` の最初に確かめ、Priority high で起票する）。
- Claude Code は、マージの関門（`.claude/hooks/merge-gate.mjs`・`src/verify-gate.ts`・`scripts/verify.mjs`）や permissions の設定（`.claude/settings.json`）を、人の承認なしに変えられます（#98）。関門を緩める変更は、PR の審査（ガードのファイルを変えた PR では `/security-review` も。「ガードの目的」）で見つけるしかありません。`settings.json` の拒否を自分で消すことや、許可している npm のコマンドの中身を書き換えることもできますが、意図的なすり抜けとして追いません（「ガードの目的」。同じユーザーで動くテストなどのコードは、もともと秘密のファイルを読めるので、守りの強さは変わりません）。
- pre-push フックは、`git push --no-verify` や `core.hooksPath` の変更で外せます。Claude Code には permissions でこれらを含むコマンドを拒否していますが、文字列の照合なので書き方によっては抜けられます（git の設定名は大文字小文字を区別しないので、`core.hookspath` と書けば当たりません）。人の操作は止めません。

### 秘密の値とガードの設定を守っているものと、その限界

実際の秘密の値は、リポジトリの外（`~/.config/member-auth/dev.vars`）に置いています（「秘密の値の置き場所」）。それを読むことは、Claude Code の permissions でも止めています（deny）。ガードの設定（`.claude/` など）の編集とマイグレーションの追加は止めず、PR の審査で見ます（2026-12-13 に決定、#98。人を待たずに進める作業が、編集の承認で止まらないようにするため）。依存の追加・更新（`npm install` などと、`package.json`・`package-lock.json` の編集）だけは、その場で人の承認が要ります（`.claude/settings.json` の `permissions.ask`）。当て済みのマイグレーションの書き換えは `npm run check` が止めます。以前の置き場所（リポジトリの直下の `.dev.vars`）の読み込みも、拒否したままにしています。

限界:

- 秘密の値のファイルは、Claude Code と同じユーザーの権限で読めます。作業ディレクトリの外に置いたので、作業ディレクトリを走査する道具（Biome・secretlint・リポジトリの中の検索など）がうっかり読むことは無くなりました。ただし、同じユーザーで動くコード（フック、Claude が書いたテストなど）は、ホームの下のファイルも読めます。Claude Code の Bash から読むことを止めているのは permissions の拒否（柵）で、パスの文字列で判定するので、`~/.config` 全体を検索するコマンドなどには当たりません。逆に、このパスを書いただけのコマンド（コミットの件名など）も止まるので、本文はファイルで渡します。
- `npm run dev` は、秘密の値を `wrangler dev --env-file` で渡します。wrangler はこのファイルを dotenv として読み（`$NAME` を展開する）、wrangler 自身の環境変数にも読み込みます。そのため実行中は、wrangler と、wrangler が起動する workerd のプロセスの環境変数にも秘密の値が入り、同じユーザーなら `/proc/<pid>/environ` などから読めます（`dev:isolated`・e2e のダミーの設定も同じ読み方）。
- permissions は、ツールの呼び出しとコマンドの文字列で判定します。名前をぼかしたコマンドで秘密を読むことは止まりません。Claude Code の動かし方（`defaultMode`）で変わり、auto mode なら auto mode の判定に、ふだんの動かし方なら、許可していないコマンドのたびに人が確かめることに任せ、どちらでもレビューで見ます。
- Claude Code のフック（`.claude/hooks/`）は、Claude と同じ権限で動きます。Stop フックは、作業ツリーに変更が残っているとき（`git status --porcelain` が空でないとき）だけ `npm run check`（テストを含む）を実行します。そのため、Claude が書いたテストのコードも、人の操作なしに動きます。
- Claude Code のサンドボックスは使っていません。Bash のコマンドだけを囲う仕組みで、秘密の値が作業ディレクトリにある限り、フックなどからは守れず、合わせるための変更が増えるためです（2026-12-12 に決定）。代わりに、秘密の値をリポジトリの外に移しました（#37）。

### ガードの目的

lint の層の規則、permissions、フック、マージの関門は、人や Claude のうっかりを止める柵として置いています。意図的にすり抜ける書き方（`../../src/` を経由する import、`core.hookspath` のような大文字小文字の違い、gh のエイリアスなど）までは追いません。文字列の照合と lint では原理的に防ぎきれず、塞ぐたびにレビューで別の書き方が見つかって、Issue が増え続けたためです（2026-12-12 に決定）。抜け道は、事故で書いてしまう形のときだけ問題として扱います。

ガードのファイルは、`CLAUDE.md`・`.claude/`・`.githooks/`・`.github/`・`package.json`・`package-lock.json`・`tsconfig.json`・`test/tsconfig.json`・`.oxlintrc.json`・`biome.json`・`knip.json`・`.gitignore`・`scripts/check-bypass.mjs`・`scripts/check-docs.mjs`・`scripts/check-migrations.mjs`・`scripts/review-input.mjs`・`scripts/verify.mjs`・`src/verify-gate.ts` です。これらを変えた PR は、`/pr-merge` が `/security-review` でも見ます。編集に人の承認が要るのは、依存に関わる `package.json`・`package-lock.json` だけです（#98）。

破られると取り返しがつかない次のものは、柵に頼らず、置き場所と権限で守ります。

| 守るもの | 守り方 | 今の状態 |
| --- | --- | --- |
| 実際の秘密の値 | 作業ディレクトリの外に置く | `~/.config/member-auth/dev.vars` に置く（`npm run dev` は直下に残っていれば止まる）。同じユーザーの権限で読めるので、Claude Code の Bash からの読み込みは permissions の拒否（柵）で止めている |
| 本番（デプロイ、秘密の登録、`--remote` など、Cloudflare に届く操作） | 人だけが行う | 本番の操作のときだけ人が `wrangler login` し、終わったら `wrangler logout` する（「本番環境に出す」）。ふだんは Claude Code が動く端末に認証情報が無い（以前にログインしたままの PC は、一度ログアウトしてから）。ログインしているあいだは Claude と同じユーザーの権限で読めるので、そのあいだは Claude Code で作業しない。permissions の拒否（柵）も残している。拒否しているのは、`npm run deploy` と、wrangler の `login`・`auth`（トークンの表示、プロファイルの作成）・`deploy`（`deployments` を含む）・`versions`・`rollback`・`triggers`・`preview`・`secret`・`delete`・`d1 delete`・`d1 time-travel`・`tail`（本番のログ）と `--remote` を含むコマンド。文字列の照合なので、これらの語を書いただけのコマンド（コミットの件名など）も止まる。本文はファイルで渡す |
| `main` | PR と、手元の確かめ・審査を通す | 「`main` を守っているものと、その限界」のとおり |

### Issue の優先度

作業中や審査で見つけた範囲外の問題は、以前からのバグも含めて、下の表で high 以上（critical・high）に当たるものを Claude Code が起票し、Priority を付けて Backlog に置きます。middle・low は起票せず、PR に 1 行で記録するだけです。起票の手順は CLAUDE.md「範囲外で見つけた問題」にあります。Priority を見直して Todo に動かすのは人です。`/issue-new` で起票する Issue も、下書きの承認のときに人が Priority を決め、起票と同時に付けます（#102）。

Priority は Project の「Priority」欄の 4 段階で、色でも見分けられます。

| Priority | 色 | 当てはまるもの | いつ直すか |
| --- | --- | --- | --- |
| critical | 赤 | セキュリティの穴、秘密・確認コード・個人情報の漏れ、データの破損・消失、費用の悪用 | 本番に出す前に必ず（出ていれば最優先） |
| high | 橙 | 会員が使えない・困る不具合（500、ログインできない）、影響が限られる個人情報の表示、開発の流れや守りがふだんの使い方で正しく働かない問題（意図的なすり抜け方は除く。「ガードの目的」） | 次に出すまでに |
| middle | 黄 | 会員への影響が小さい不具合、開発環境の不具合 | 計画して |
| low | 青 | 表示・文言の小さな改善、念のための整備、閉じてよいもの | 余裕があるときに |

## 登録・認証の守り

会員登録・ログイン・本人確認・連絡先の変更・回復の流れ全体を、情報漏えいの観点で調べた結果です（#95）。拠り所は OWASP ASVS 5.0（認証・セッション・個人情報の章）、WSTG（Identity Management・Authentication のテスト）、Cheat Sheet（Authentication、Session Management）です。ルートを足したら、下の表にも書きます（`test/routes-doc.test.ts` が書き忘れを止めます）。

### ルートごとの値・メール・ログ・Cookie

どのルートにも共通すること:

- HTML と JSON の応答には `Cache-Control: no-store`、すべての応答にセキュリティのヘッダー（CSP・`X-Frame-Options`・`Referrer-Policy` など。`src/http/headers.ts`）を付けます
- POST は、ほかのサイトからの送信を拒否します（`hono/csrf`。`src/app.ts`）
- ログに残すのは、メールの送信の失敗（応答の番号と種類だけで、宛先は出さない。`src/infra/smtp.ts`・`src/infra/mail.ts`）と、想定外の例外だけです。表の「ログ」の欄は、それ以外に残すものを書きます
- Cookie はすべて `HttpOnly`・`SameSite=Lax`、https では `Secure` です。画面をまたいで覚える値は暗号化し（`src/http/cookies.ts`。中身は利用者にも読めない）、そのほかは乱数です

| ルート | 受け取る値 | 返す値（画面・転送先） | 送るメール | ログ | 置く Cookie |
| --- | --- | --- | --- | --- | --- |
| `GET` `/` | `?error`・`?done`（決まったコードだけを文に引く） | ログイン画面。ログイン中は `/mypage`、`?error=SIGNUP_REQUIRED` は `/signup` へ | なし | なし | なし |
| `POST` `/login/:provider{line\|google}` | なし | LINE・Google の認可の画面へ | なし | なし | Better Auth の state（OAuth の照合） |
| `POST` `/logout` | なし | `/` へ | なし | なし | セッションを消す |
| `GET` `POST` `/login/email` | メールアドレス、Turnstile のトークン | コードの画面へ（会員の有無で変わらない） | ログインコード（会員の有無を問わず。回数制限） | なし | `otp_email`（暗号化・10 分） |
| `GET` `/login/email/code` | なし | コードの画面（宛先は伏せる） | なし | なし | なし |
| `POST` `/login/email/resend` | なし | コードの画面と再送の案内 | ログインコード | なし | なし |
| `POST` `/login/email/verify` | 確認コード | 会員なら `/mypage`、いなければ会員を作らずに `/signup` | 新しい端末の通知（会員で、初めての端末のとき） | なし | セッション・端末（`mdev`）、登録の途中（`signup`。乱数で、D1 にはハッシュ） |
| `GET` `POST` `/signup` | 姓・名・セイ・メイ・電話番号（確かめたアドレスが無ければメールアドレスも） | 入力の画面。完了なら `/mypage?done=registered`、コードが要れば `/signup/verify`、途中の情報が無い・期限切れならログイン画面 | 完了なら電話番号の登録の通知。コードが要るときは、ログインコードか、会員のアドレスならお知らせ | なし | 完了ならセッション・端末を置き、`signup` を消す |
| `GET` `/signup/verify` | なし | コードの画面（宛先は伏せる。会員の有無で変わらない） | なし | なし | なし |
| `POST` `/signup/resend` | なし | コードの画面と再送の案内 | ログインコードかお知らせ | なし | なし |
| `POST` `/signup/verify` | 確認コード | 完了なら `/mypage?done=registered`、確かめるあいだに同じアドレスの会員ができたら `/?error=signup_registered` | 電話番号の登録の通知 | なし | セッション・端末を置き、`signup` を消す |
| `POST` `/signup/cancel` | なし | `/?done=signup_cancelled` | なし | なし | `signup` を消す |
| `GET` `POST` `/onboarding` | すでにいる会員で足りない項目 | 入力の画面。済めば `/mypage?done=registered`、メールアドレスを登録するなら `/onboarding/verify` | 電話番号の登録の通知、メールアドレスの確認コード | なし | `onboard`（暗号化・10 分） |
| `GET` `/onboarding/verify` | なし | コードの画面（宛先は伏せる） | なし | なし | なし |
| `POST` `/onboarding/resend` | なし | コードの画面と再送の案内 | 確認コード | なし | `onboard` |
| `POST` `/onboarding/verify` | 確認コード | `/mypage?done=registered` | 電話番号の登録の通知 | なし | `onboard` を消す |
| `GET` `/mypage` | `?done`・`?error`（決まったコードだけ） | マイページ（本人の情報だけ） | なし | なし | なし |
| `POST` `/sessions/revoke-others` | なし | `/mypage?done=revoked` | なし | なし | なし |
| `GET` `/reauth` | なし | 本人確認の画面（本人のログイン方法だけ） | なし | なし | なし |
| `GET` `/reauth/cancel` | なし | 元の画面へ | なし | なし | `reauth_intent` を消す |
| `POST` `/reauth/:provider{line\|google}` | なし | LINE・Google の認可の画面へ | なし | なし | Better Auth の state |
| `POST` `/reauth/email` | なし | コードの画面（宛先は本人の確認済みのアドレスだけ） | ログインコード | なし | なし |
| `POST` `/reauth/email/verify` | 確認コード | `/reauth/done` | なし | なし | 新しいセッション |
| `GET` `/reauth/done` | なし | 続きの画面へ（決まったパスだけ。別の会員なら操作しない） | なし | なし | `reauth_intent` を消す |
| `GET` `POST` `/profile` | 姓・名・セイ・メイ | 入力の画面、`/mypage?done=profile` | なし | なし | `reauth_intent`（ログインから 10 分を過ぎたとき。暗号化） |
| `GET` `POST` `/phone/change` | 電話番号 | 入力の画面、`/mypage?done=phone` | 電話番号の変更の通知 | なし | `reauth_intent` |
| `GET` `POST` `/email/change` | 新しいメールアドレス | コードの画面へ | 新しいアドレスに確認コード（ほかの会員のアドレスには送らない） | なし | `change_email`（暗号化・10 分）、`reauth_intent` |
| `GET` `/email/change/code` | なし | コードの画面（宛先は伏せる） | なし | なし | なし |
| `POST` `/email/change/resend` | なし | コードの画面と再送の案内 | 確認コード | なし | なし |
| `POST` `/email/change/verify` | 確認コード | `/mypage?done=email` | 前のアドレスに変更の通知（新しいアドレスは伏せる） | なし | `change_email` を消す |
| `GET` `POST` `/link/:provider{line\|google}` | なし | 確認の画面、LINE・Google の認可の画面へ | なし | なし | Better Auth の state、`reauth_intent` |
| `GET` `POST` `/unlink/:provider{line\|google}` | なし | 確認の画面、`/mypage?done=unlinked` | なし | なし | `reauth_intent` |
| `GET` `/passkeys/add` | なし | パスキーの登録の画面（登録は `/api/auth/passkey/*`） | なし | なし | `reauth_intent` |
| `GET` `POST` `/passkeys/:id{[A-Za-z0-9_-]+}/delete` | パスキーの id（本人のものだけ） | 確認の画面、`/mypage?done=passkey-deleted` | なし | なし | `reauth_intent` |
| `GET` `POST` `/account/delete` | なし | 確認の画面、`/?done=deleted` | なし | 退会の失敗（状態と Better Auth の応答） | セッションを消す |
| `GET` `/help/recovery` | なし | 案内のページ（会員の情報は出さない） | なし | なし | なし |
| `GET` `/api/me` | なし | ログイン中の本人の情報（JSON）。未ログインは 401 | なし | なし | なし |
| `GET` `POST` `/api/auth/*` | Better Auth の API（下の表） | Better Auth の応答 | 新しい端末の通知（ログインのとき） | Better Auth の誤り | セッション・端末・登録の途中・Better Auth の state など |

### /api/auth で開いている API

画面から呼ぶ API（メールのコードの送信と確かめ、メールアドレスの変更、新規登録の完了）は、`disabledPaths` と `SERVER_ONLY` で閉じています（`src/infra/auth.ts`。e2e「画面から呼ぶ API は /api/auth から直接は呼べない」）。開いているものは次のとおりです。どれも Better Auth の回数制限（同じ IP は 1 分に 60 回）と、ほかのサイトからの呼び出しや戻り先を拒否する仕組み（`trustedOrigins`）が付きます。Better Auth を更新して API が増えると、`test/routes-doc.test.ts` が表の書き忘れを止めます。「使わない」は、このアプリの画面からは呼ばないものです。

| API | 受け取る値 | 返す値 | 送るメール | ログ | 置く Cookie | 守り |
| --- | --- | --- | --- | --- | --- | --- |
| `GET` `POST` `/api/auth/callback/:id` | LINE・Google からの code・state | 会員なら戻り先（`/mypage` など）。新しい人は会員を作らず `/?error=SIGNUP_REQUIRED`、失敗は `/?error=…` | 新しい端末の通知（会員で、初めての端末のとき） | Better Auth の誤り | セッション・端末（会員）、`signup`（新しい人）。state を消す | state を Cookie と照合する。新しい会員は作らない（`src/infra/social-signup.ts`） |
| `POST` `/api/auth/sign-in/social` | provider・戻り先（`callbackURL` など）・ID トークン | LINE・Google の認可の画面の URL（ID トークンなら会員のセッション。新しい人は登録の途中） | 新しい端末の通知（ID トークンで会員のとき） | なし | state、セッション・端末、`signup` | 戻り先は同じオリジンだけ（e2e「戻り先にほかのサイトを渡しても…」）。画面は `/login/:provider` から呼ぶ |
| `GET` `/api/auth/passkey/generate-authenticate-options` | なし | パスキーでのログインのチャレンジ | なし | なし | チャレンジの Cookie | 会員の情報を返さない |
| `POST` `/api/auth/passkey/verify-authentication` | パスキーの応答 | 会員のセッション（JSON） | 新しい端末の通知 | なし | セッション・端末 | 署名を確かめる（Playwright の e2e「パスキーの登録・ログイン…」） |
| `GET` `/api/auth/passkey/generate-register-options` | なし | 登録のチャレンジ | なし | なし | チャレンジの Cookie | ログイン中だけ |
| `POST` `/api/auth/passkey/verify-registration` | パスキーの応答 | 登録する | なし | なし | なし | 本人確認（ログインから 10 分以内）が要る |
| `GET` `/api/auth/passkey/list-user-passkeys` | なし | 本人のパスキー | なし | なし | なし | 本人のものだけ |
| `POST` `/api/auth/passkey/update-passkey` | id・名前 | 名前を変える | なし | なし | なし | 本人のものだけ（使わない） |
| `POST` `/api/auth/passkey/delete-passkey` | id | 削除する | なし | なし | なし | 本人のものだけ。本人確認が要る（`hooks.before`）（画面は `/passkeys/:id/delete` から呼ぶ） |
| `GET` `POST` `/api/auth/get-session` | なし | 本人のセッションと会員の情報（JSON） | なし | なし | セッションの延長 | 本人だけ。`no-store`（使わない。画面はサーバーの中で呼ぶ） |
| `GET` `/api/auth/list-sessions` | なし | 本人のセッション | なし | なし | なし | ログインから 10 分以内だけ（使わない） |
| `GET` `/api/auth/list-accounts` | なし | 本人のログイン方法 | なし | なし | なし | 本人だけ（使わない） |
| `GET` `/api/auth/account-info` | accountId | 本人の LINE・Google のプロフィール | なし | なし | なし | 本人のアカウントだけ（使わない） |
| `POST` `/api/auth/get-access-token` | providerId | 本人の LINE・Google のトークン | なし | なし | なし | 本人のものだけ（使わない） |
| `POST` `/api/auth/refresh-token` | providerId | 本人の新しいトークン | なし | なし | なし | 本人のものだけ（使わない） |
| `POST` `/api/auth/sign-out` | なし | ログアウトする | なし | なし | セッションを消す | 本人だけ（画面は `/logout` から呼ぶ） |
| `POST` `/api/auth/revoke-session` | セッションのトークン | 消す | なし | なし | なし | 本人のものだけ（使わない） |
| `POST` `/api/auth/revoke-sessions` | なし | すべて消す | なし | なし | セッションを消す | 本人だけ（使わない） |
| `POST` `/api/auth/revoke-other-sessions` | なし | ほかのセッションを消す | なし | なし | なし | 本人だけ（画面は `/sessions/revoke-others` から呼ぶ） |
| `POST` `/api/auth/update-session` | 追加の項目 | 更新する | なし | なし | なし | 基本の項目は変えられない（使わない） |
| `POST` `/api/auth/link-social` | provider・戻り先 | LINE・Google の認可の画面の URL | なし | なし | state | 本人確認（10 分以内）が要る（`hooks.before`）。戻り先は同じオリジンだけ（画面は `/link/:provider` から呼ぶ） |
| `POST` `/api/auth/unlink-account` | providerId | ログイン方法を外す | なし | なし | なし | 本人確認が要る。直接呼ぶと最後のログイン方法も外せる（下の「残る危険」）（画面は `/unlink/:provider` から呼ぶ） |
| `POST` `/api/auth/delete-user` | なし | 本人を退会させる | なし | なし | セッションを消す | 本人確認（10 分以内）が要る（画面は `/account/delete` から呼ぶ） |
| `GET` `/api/auth/delete-user/callback` | トークン | 断る | なし | Better Auth の誤り | なし | 退会の確認メールを使わないので、トークンができない |
| `POST` `/api/auth/update-user` | 表示名・画像 | 更新する | なし | なし | なし | お名前（姓・名）・読み・電話番号は `input: false` で変えられない。表示名（`name`）と画像は変えられる（下の「残る危険」）（使わない） |
| `POST` `/api/auth/sign-up/email` | メールアドレス・パスワード・表示名 | 断る | なし | Better Auth の誤り | なし | パスワードを有効にしていない。会員の作成も止める（e2e「パスワードの API は使えず…」） |
| `POST` `/api/auth/sign-in/email` | メールアドレス・パスワード | 断る | なし | Better Auth の誤り | なし | パスワードを有効にしていない（e2e） |
| `POST` `/api/auth/request-password-reset` | メールアドレス | 断る | なし | Better Auth の誤り | なし | パスワードの再設定のメールを設定していない（e2e） |
| `GET` `/api/auth/reset-password/:token` | トークン・戻り先 | 断る（403） | なし | なし | なし | 戻り先は同じオリジンだけ（e2e「戻り先にほかのサイトを渡しても…」）。トークンができない |
| `POST` `/api/auth/reset-password` | トークン・パスワード | 断る | なし | なし | なし | トークンができない |
| `POST` `/api/auth/change-password` | 今と新しいパスワード | 断る | なし | なし | なし | パスワードのログイン方法を作らない |
| `POST` `/api/auth/verify-password` | パスワード | 断る | なし | なし | なし | パスワードのログイン方法を作らない |
| `POST` `/api/auth/send-verification-email` | メールアドレス | 断る | なし | Better Auth の誤り | なし | 確認のメールを設定していない（e2e） |
| `GET` `/api/auth/verify-email` | トークン | 断る | なし | なし | なし | 確認のメールを送らないので、トークンができない（トークンは秘密の値で署名） |
| `GET` `/api/auth/ok` | なし | `{ "ok": true }` | なし | なし | なし | 会員の情報を返さない |
| `GET` `/api/auth/error` | `?error` | Better Auth の誤りの画面 | なし | なし | なし | 会員の情報を出さない（使わない。誤りは `/` に回す） |

### 観点ごとの守りとテスト

| 観点 | 守っている仕組み | 確かめるテスト |
| --- | --- | --- |
| (1) 会員の有無が分かる応答 | メールアドレスでのログインは、会員の有無を問わず同じ応答で、同じくログインコードを送る。LINE などの新規登録で入力したアドレスが会員のものでも、同じ応答にし、コードの代わりにお知らせを送る（コードは作るが送らず、間違えた回数・期限の応答も同じ） | e2e「情報漏えいの確認: 会員のいるアドレス・いないアドレスで…」「LINE の新規登録で、ほかの会員のメールアドレスを入力しても…」 |
| (2) URL・ログ・画面・メールに出る個人情報と確認コード | 転送先は決まったパスだけ。ログには宛先とコードを出さない（コードを出す送信方法 `console` は `BASE_URL` が localhost のときだけ）。画面の宛先は伏せる。Cookie は暗号化。メールにリンクを入れない | e2e「情報漏えいの確認: 応答の転送先・ヘッダー・Set-Cookie と wrangler のログに…」「メールのコードで会員登録（端末A）」、単体 `test/mail.test.ts` |
| (3) Cookie の属性と中身 | `HttpOnly`・`SameSite=Lax`、https では `Secure`（端末と登録の途中は `__Host-` も）。アプリが置く Cookie の属性は 1 か所（`src/http/cookies.ts` の `cookieOptions`）で決める。画面をまたぐ値は暗号化（AES-GCM。Cookie の名前を結び付け、付け替えを防ぐ）、そのほかは乱数 | e2e「情報漏えいの確認: HTML と JSON の応答はすべて no-store、Cookie はすべて HttpOnly・SameSite」、単体 `test/cookies.test.ts`（https の `Secure`）・`test/seal.test.ts`・`test/signup.test.ts`・`test/session.test.ts`。Better Auth が置く Cookie（セッション・state・パスキーのチャレンジ）と、Better Auth の中で置く端末・LINE や Google の登録の途中の Cookie は、e2e が http で動くので `Secure` を確かめられない（`BASE_URL` が https のとき、`useSecureCookies` と `secure: config.secure` を渡している。`src/infra/auth.ts`・`src/infra/social-signup.ts`） |
| (4) 登録の途中の情報 | 32 バイトの乱数の Cookie で指し、D1 にはハッシュだけ。1 時間で無効。完了・取り消し・期限切れで消し、同じ Cookie では二度と完了できない。Cookie を持つブラウザだけが続けられる | e2e「メールのコードで会員登録（端末A）」「新規登録の途中: 無い・期限切れ・やめたとき…」 |
| (5) セッション | ログイン・登録の完了・本人確認で、Better Auth が新しいセッションを作る（前のセッションを引き継がない）。登録の途中の Cookie はセッションの代わりにならない。本人確認の続きは、会員とセッションに結び付けて暗号化する | e2e「メールのコードで会員登録（端末A）」「メールのコードで本人確認すると元の操作に戻り、古いセッションは消える」「本人確認の途中で別の会員としてログインすると…」 |
| (6) LINE・Google | state を Cookie と照合（Better Auth）。戻り先は固定のパス。Google は信頼済みに含めず、メールアドレスが確認済み同士のときだけ自動で結び付く。識別子は確かめたトークンから取り、フォームや URL からは受け取らない | e2e「LINE ログインの転送先」「Google ログインの転送先」「Google で始めた新規登録」、単体 `test/signup.test.ts` |
| (7) 確認コード | 6 桁・5 分・3 回まで（Better Auth。ハッシュで保存）。再送は間隔を延ばし、同じ宛先は 1 時間に 5 回、同じ IP は 30 回まで。ほかの会員のアドレスに作るコードは、本人のログインコードとは別の種類 | e2e「コードの再送」「LINE の新規登録で、ほかの会員の…」（4 回目で使えなくなる、本人のログインコードは使える） |
| (8) 回数制限の抜け道 | IP は Cloudflare が付ける `cf-connecting-ip` だけを使い、IPv6 は /64 をまとめて 1 つと数える（アドレスを変えてすり抜けられないように。Better Auth の制限と同じ）。送信は宛先ごと・IP ごと、ほかの会員のものかの確かめは IP ごと（1 時間に 30 回）、Better Auth の API は IP ごと | e2e「コードの再送」「ほかの会員が登録している電話番号は…」、単体 `test/throttle.test.ts`・`test/taken-check.test.ts` |
| (9) 他サイトからの送信・オープンリダイレクト | `hono/csrf` と Better Auth の `trustedOrigins`。本人確認の戻り先は決まったパスだけ（`src/http/session.ts`）。OAuth の戻り先は固定で、Better Auth の API に渡す戻り先も同じオリジンだけ | e2e「他サイトからのフォーム送信は 403」「情報漏えいの確認: 戻り先にほかのサイトを渡しても、そこへは転送しない」 |
| (10) キャッシュと `Referrer-Policy` | HTML と JSON に `no-store`。`Referrer-Policy: strict-origin-when-cross-origin`。URL に個人情報を入れない | e2e「情報漏えいの確認: HTML と JSON の応答はすべて no-store…」「ログイン画面とセキュリティヘッダー」 |
| (11) 同時に送ったときの二重登録 | `user` の `email`・`phoneNumber`、`account` の（`providerId`・`accountId`）の一意の制約。完了のときに確かめ直して、どれと重なったかを知らせる | e2e「新規登録の途中: …ほかの端末で先に済んだら会員を増やさない」「登録の完了の時点で、同じ LINE・Google のアカウントの会員がすでにあれば…」 |

### 残る危険

| 危険 | 抑えている仕組み | 受け入れる理由 |
| --- | --- | --- |
| 電話番号の重複の案内で、その番号が会員のものと分かる | 同じ IP から 1 時間に 30 回まで | 番号は確認コードで確かめない連絡先で、重複は受け付けないため、知らせないと入力し直せない（運営初期の割り切り。#89） |
| すでにいる会員が `/onboarding` でメールアドレスを登録するとき、ほかの会員のアドレスだとその場で知らせる | ログイン中の会員だけが使える。同じ IP から 1 時間に 30 回まで | 届くのは、メールアドレスの無い以前からの会員（以前に登録した LINE の会員など）だけ。新規登録は #93 で応答を同じにした |
| メールアドレスの変更で、ほかの会員のアドレスにはコードを送らないので、応答が速い | 本人確認（ログインから 10 分以内）が要り、宛先ごと・IP ごとの回数制限がある | Better Auth の作りによる差で、ログイン中の会員だけが試せる（「運用メモ」） |
| 新規登録の完了の時点で、同じメールアドレスの会員がいると「すでに会員登録されています」と出す | コードで本人のアドレスと確かめたあとだけ | アドレスの持ち主にだけ分かることなので、漏えいにならない |
| 登録の途中の Cookie を持つブラウザを、ほかの人が 1 時間のうちに使うと、登録を続けられる | 期限 1 時間、「登録をやめる」で消える | 端末を直接触る前提で、前はセッション（60 日）がすぐにできていたので悪くなっていない |
| 本人確認（10 分ルール）のあいだに LINE・Google のログインで別の会員に入ると、続きの操作をしない | 続きは会員とセッションに結び付けて確かめる | 正しく止まる（e2e で確かめている） |
| 他人が、ある宛先へのコードの送信を 1 時間の上限（5 回）まで使い切ると、その人はメールでのログイン・本人確認ができなくなる（middle） | 再送の間隔を延ばす。Turnstile（設定したとき）は最初の送信にかかる | 宛先ごとの上限は、他人のアドレスへの大量の送信（費用と迷惑）を止めるために要る。直すなら、ログイン中の本人の操作の枠を分ける、宛先と IP の組で数える、再送にも Turnstile をかける |
| IPv6 の /64 を多く持つ人や、多くの IPv4 を使う人は、IP ごとの上限（重複の確かめ・送信）を超えて試せる（middle） | IPv6 は /64 で数える。送信は宛先ごとの上限もある | IP で数える限り避けられない。直すなら、`/signup` でメールアドレスを入力するときと `/email/change` に Turnstile をかけるか、Cloudflare の WAF で回数を制限する |
| 新規登録のお知らせのメールは、ふだんの通知と同じ送り方（打ち切りなし、SES の 429・5xx は 10 回まで送り直す）なので、SES や SMTP が不調なときは、確認コード（5 秒で打ち切り、送り直しは 2 回まで）と応答時間がずれ、会員のアドレスか分かりうる（low） | ふだんの状態では同じ応答で、宛先ごと・IP ごとの回数制限がある | 送り先のサービスが不調なときだけのずれ。直すなら、お知らせも確認コードと同じ送り方にする |
| `/api/auth/update-user` で表示名（`name`）と画像を、検査せずに変えられる（low） | お名前（姓・名）・読み・電話番号は変えられない。画面のお名前は姓・名から作る | 本人の表示名だけで、ほかの会員には見えない（`/api/me` の `name` には出る）。直すなら、`/update-user` を `disabledPaths` に入れる |
| `/api/auth/unlink-account` を直接呼ぶと、最後のログイン方法も外せる（low） | 本人確認（10 分以内）が要る | 本人の操作で本人が困るだけ（画面は `canRemove` で止める）。直すなら、`/unlink-account` を `disabledPaths` に入れる |
| 確認コードをメールの件名に入れているので、ロック画面の通知などに出る（low） | コードは 5 分で無効、3 回まで | 入力しやすさのため（多くのサービスと同じ）。直すなら、件名からコードを外す |
| 確認コードを塩なしの SHA-256 で D1 に置いている（6 桁なので、D1 の写しがあれば戻せる）（low） | コードは 5 分で無効。D1 は Cloudflare の中だけ | D1 の写しを持つ人には、ほかの情報も見える。直すなら、Better Auth の `storeOTP` を `"encrypted"` にする |
| Google がメールアドレスを未確認と返すと、会員のアドレスなら「同じメールアドレスの会員情報がすでにあります」と出る（low・未確認） | Google のアカウント 1 つにつき 1 回しか試せない | Google が未確認と返すアカウントを作れるかは確かめていない。直すなら、汎用の文にする |
| 画面をまたいで覚える Cookie（`otp_email`・`change_email`・`onboard`・`reauth_intent`）に `__Host-` を付けていない（low） | 暗号化しているので、差し込まれても読めず、書き換えも通らない | 同じドメインの別のサブドメインを使っていない。直すなら、https では `__Host-` を付ける |

## 設計書からの変更点・実装で決めたこと

- **会員は、必須の情報がそろって確かめられた時点で作る。** メールのログインコード・LINE・Google で本人を確かめた時点では会員を作らず、登録の途中の情報として 1 時間だけ持つ。途中でやめても会員は残らない（登録の済んでいない会員情報を残さないため。Clerk などと同じ考え方）。
  - Better Auth の `user.validateUserInfo` で、Better Auth が自分で会員を作る経路（メールのコード、LINE・Google のコールバック）をすべて止め（`src/domain/signup.ts`）、新規登録の完了の処理（`src/infra/signup-completion.ts`。`/api/auth` からは呼べない）だけが会員・ログイン方法・セッションを作る。
  - LINE・Google の識別子は、Better Auth が確かめたトークンから取ったもの（`validateUserInfo` が受け取るプロフィールから、Better Auth と同じ `accountSubject` で作る）だけを使い、フォームや URL からは受け取らない（`src/infra/social-signup.ts`）。
  - 途中の情報は D1 の `verification` テーブルに置き、それを指す Cookie の値は推測できない乱数（D1 にはハッシュだけ）。完了・取り消し・期限切れで消し、同じ Cookie では二度と完了できない。
  - 完了の時点で、同じメールアドレス・電話番号・LINE や Google のアカウントの会員がすでにあれば（ほかの端末で先に済んだときなど）、会員を作らずに知らせる。同じアカウントは D1 の一意の索引（`account` の `providerId`・`accountId`）も止める。
  - 新規登録で入力したメールアドレスがほかの会員のものでも、画面では知らせない（上の「会員登録の流れ」）。コードは作るが送らず、確かめの画面で間違えた回数・有効期限の応答も、会員のいないアドレスと同じにする。
- **LINE からはメールアドレスを受け取らない。** LINE のメールアドレスは「未確認」扱いです。Better Auth 1.7 は、未確認のアドレスと同じアドレスでメールのコードによるログインがあると、その会員の LINE 連携とログイン中の端末をすべて消します（乗っ取り対策）。LINE で登録した会員がメールでログインしただけで LINE ログインが消えるのを避けるため、LINE からは内部用アドレス（`line-…@noemail.invalid`）を受け取る形にし（Better Auth はメールアドレスが無いと止まるため）、新規登録では、メールアドレスを入力してもらって確認コードで確かめます。以前に登録した LINE の会員には内部用アドレスが残っていることがあり、その場合はマイページか `/onboarding` で確認コードを使って登録してもらいます。
- **ログイン中の端末の一覧は D1 を直接読む。** Better Auth の `list-sessions` は、ログインから `freshAge` を過ぎると使えないためです。
- **10分ルール。** `session.freshAge` を 600 秒にしています。Better Auth が自分で確かめない API（ログイン方法の追加、パスキーの削除、メールアドレスの変更）も、`hooks.before` で同じ基準で拒否します（`SESSION_NOT_FRESH`）。画面側では、拒否される前に本人確認画面へ回し、終わったら元の操作に戻します。本人確認の前のセッションは消します。
- **メールでのログインとメールアドレスの変更は画面（Hono）からだけ呼ぶ。** 回数制限（下の「確認コードの再送」）と Turnstile をかけるため、`/api/auth` の該当エンドポイントは `disabledPaths` で閉じています。
- **通知の対象。** 会員の最初の端末（会員登録した端末）は通知しません。通知メールは確認済みのメールアドレスにだけ送り、同じ会員には1時間に3通までです。
- **LINE での本人確認では自動ログインを止める**（`disable_auto_login`）。Google はアカウント選択画面を出しますが、パスワードの再入力までは求めません。
- **メールアドレス・電話番号・お名前を必須にする。** 確認コードはメールアドレスにだけ送る。電話番号は連絡先として必須にし、確認コードでは確かめない（電話番号を確かめる手段は費用がかかるため、運営初期はメールでの確認に統一する。2026-12-12 決定、#89）。お名前は契約・連絡に使う最低限の本人情報として、姓・名とその読み（全角カタカナのセイ・メイ）を本人の入力で受け取る（生年月日・住所は取らない。2026-12-12 決定、#90）。読みは、ひらがな・半角カナを全角カタカナに直し、カタカナ（長音・中点を含む）30 文字以内だけを受け付ける。メールアドレスと電話番号は、どちらも 1 つの会員だけが使える。電話番号はハイフンなしの 11 桁で持つ。どちらも変更できるが、削除はできない。
- **ほかの会員が登録している電話番号は受け付けない。** 持ち主を確かめられないので、自動では付け替えず、前の会員からも外さない。他人の番号を先に登録して塞げてしまうことは、運営初期の割り切りとする。
- **ほかの会員が登録している電話番号は、お問い合わせを受けて運営が確かめ、前の会員から外す。** 知らせる案内には、心当たりが無いとき（番号を新しく契約したときなど）はお問い合わせくださいという文とお問い合わせ先を添える（`SUPPORT_URL` があるとき）。運営の手順は「運用メモ」。
- **メールアドレスを変えたら、前のアドレスに知らせる。** 乗っ取りに気づけるようにするため。通知にリンクは入れず、ログイン画面の「メールアドレスが使えなくなった方」を案内する。
- **メールアドレスが使えなくなったら、ほかのログイン方法で入って変える。** 顔・指紋、LINE、Google のどれかで入り、マイページでメールアドレスを変える（案内は `/help/recovery`）。どれも無ければ、お問い合わせを受けて運営が直す（PoC の段階では「運用メモ」の手順で、人が本番の D1 を直す。管理機能は #97）。そのため、ログイン方法がメールアドレスだけの会員には、マイページでほかの方法の登録を勧める。電話番号はログインに使わないので、使えなくなったらログインして変えるだけ。
- **電話番号は日本の携帯電話番号（070・080・090）だけを受け付ける。**
- **確認コードの再送は、待たせずに連打だけを抑える。** メールは1通ごとに費用と迷惑がかかるため回数を制限しつつ、利用者が待たされないようにしています。
  - 再送の間隔は送るたびに延ばす（1回目の再送は30秒後、2回目は60秒後、それ以降は120秒後）。同じ送り先は1時間に5回まで、同じ IP は1時間に30回まで。
  - メールアドレス・電話番号がほかの会員のものかを知らせる確認（新規登録・会員登録・電話番号の変更）も、合わせて同じ IP は1時間に30回まで（知らせると、そのアドレスや番号が会員のものと分かるため）。超えたら確かめずに、時間をおいてもらう。
  - IP ごとの回数は、IPv6 では /64 をまとめて 1 つと数える（1 つの回線や VPS には /64 が割り当てられることが多く、アドレスを変えるだけで上限をすり抜けられないように。#95）
  - 再送ボタンは押せるようになるまで無効にし、「あと○秒で再送できます」と出す（`src/client/resend.client.js`。上限に達したときは「○時○分から」、再開が翌日なら「明日 ○時○分から」。画面の案内も同じく「明日 ○時○分以降に」）。早く押しても赤いエラーにはせず「前のコードがまだ使えます」と案内し、何も送らない。
  - 送ったばかりの送り先をもう一度入力したとき（戻るボタンや「入力した内容を直す」）は、送り直さずにコードの入力画面へ進める。届いたコードはそのまま使える（会員登録では、送ってから4分以内なら送り直さない）。
- **毎日 3:23（日本時間）に掃除する。** 期限切れのセッションと確認コード、新規登録の途中の情報、古い回数制限の記録、400日使われていない端末の記録を消します。

## 運用メモ

- 通知メールの送信に失敗しても、ログイン自体は続きます（失敗はログに出ます）。確認コード（ログイン・本人確認・会員登録・メールアドレスの登録と変更のメール）が送れなかった場合は、画面にその旨を出します。そのため、これらの画面は送信が終わるまで応答を待ちます。確認コードの送信は 5 秒ほどで打ち切り、それまでに送れなければ送れなかったものとして扱います（送り先が応答しないときと、SES が 429・5xx を返したときの送り直しを含めて 5 秒ほど。送り直しは 2 回まで）。画面が待たない通知メールは打ち切らず、SES の 429・5xx を 10 回まで送り直します。SMTP で送るときは、確認コードのメールも通知メールも送り直しません（レンタルサーバーの 4xx は送信数の上限のことが多く、送り直すと悪化するため）。確認コードのメールは同じく 5 秒ほどで打ち切り、通知メールも、応答しないサーバーで止まり続けないよう 30 秒で打ち切ります。
- メールアドレスの登録・変更では、ほかの会員が使っているアドレスにはコードを送らないので、送るアドレスより早く応答します。応答時間の差から、そのアドレスが使われているかを推測できます（すでにいる会員が `/onboarding` でメールアドレスを登録するときは、その場で「すでに別の会員情報で使われています」と出します。どちらも「登録・認証の守り」の「残る危険」で受け入れています）。回数制限（アドレスごと・IP アドレスごと）で、試せる回数を抑えています。
- `BASE_URL` が `https://` のとき、Cookie は `Secure` 付き（端末の識別 Cookie は `__Host-` 付き）になり、HSTS ヘッダーも付きます。
- LINE アプリ内のブラウザではパスキーが使えない場合があります。その場合は Safari や Chrome で開き直すよう画面に案内しています。

### お問い合わせを受けたとき（メールアドレス・電話番号）

管理機能ができるまで（#97）は、お問い合わせを受けて、人が本番の D1 を直します。本人の確かめ方（登録の日時・お名前・電話番号を伺うなど）と、確かめられなかったときの扱いは、運営が決めます。本番に届くコマンド（`--remote`）は、人が実行します。

1. 対象の会員を確かめる（メールアドレスで探すときは小文字で書く）

   ```sh
   npx wrangler d1 execute DB --remote --command "SELECT id, email, phoneNumber, familyName, givenName, createdAt FROM user WHERE email = '<今のアドレス>' OR phoneNumber = '<電話番号>'"
   ```

2. メールアドレスが使えなくなった会員のアドレスを書き換える。新しいアドレスは小文字で書き、ほかの会員のものでないことを 1 の SELECT で先に確かめる（ほかの会員のものなら、一意の制約で失敗する）

   ```sh
   npx wrangler d1 execute DB --remote --command "UPDATE user SET email = '<新しいアドレス>', emailVerified = 1, updatedAt = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = '<会員の id>'"
   ```

   乗っ取られてメールアドレスを変えられたと分かったとき（前のアドレスに届く通知から問い合わせがあったときなど）は、続けて、その会員のログイン状態をすべて消し、乗っ取られたあとに足されたパスキーと LINE・Google を確かめて消す（`createdAt` で見分ける）

   ```sh
   npx wrangler d1 execute DB --remote --command "DELETE FROM session WHERE userId = '<会員の id>'"
   npx wrangler d1 execute DB --remote --command "SELECT id, name, createdAt FROM passkey WHERE userId = '<会員の id>'"
   npx wrangler d1 execute DB --remote --command "SELECT id, providerId, createdAt FROM account WHERE userId = '<会員の id>'"
   npx wrangler d1 execute DB --remote --command "DELETE FROM passkey WHERE id = '<消すパスキーの id>' AND userId = '<会員の id>'"
   npx wrangler d1 execute DB --remote --command "DELETE FROM account WHERE id = '<消すログイン方法の id>' AND userId = '<会員の id>'"
   ```

3. ほかの会員が登録している電話番号を、前の会員から外す（番号はハイフンなしの 11 桁）。外された会員は、次にログインしたときに電話番号の入力を求められる

   ```sh
   npx wrangler d1 execute DB --remote --command "UPDATE user SET phoneNumber = NULL, updatedAt = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE phoneNumber = '<電話番号>'"
   ```

4. 電話番号を外された会員には、その会員の確認済みのメールアドレスへ、運営から連絡する（番号を外したことと、心当たりが無ければ問い合わせてほしいこと）

手順の SQL は、`npm run dev:isolated` のデータで試せます（`--remote` の代わりに `--local --persist-to .wrangler/isolated` を付ける）。

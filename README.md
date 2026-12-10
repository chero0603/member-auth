# 会員ログイン・マイページ基盤

設計書「会員ログイン・マイページ基盤 設計書」に沿った実装です。Cloudflare Workers と D1 の上で動き、画面はサーバー側で HTML を作ります。

## できること

| 機能 | 内容 |
| --- | --- |
| ログイン・会員登録 | LINE・Google・メールアドレス（6桁のコード）。初めての方はそのまま会員登録 |
| 顔・指紋でログイン | パスキー（WebAuthn）。マイページで登録し、ログイン画面で使う |
| マイページ | お客さま情報、ログイン方法の追加・解除、パスキーの削除、ログイン中の端末、ほかの端末のログアウト、退会 |
| 新しい端末からのログイン通知 | 初めての端末・ブラウザでログインすると、確認済みのメールアドレスに通知（リンクなし）。マイページにも7日間表示 |
| 重要操作の前の本人確認 | ログインから10分を過ぎると、ログイン方法の追加・解除、パスキーの追加・削除、メールアドレスの変更、退会の前にもう一度ログインしてもらう |

使っているもの：Hono 5、Better Auth 1.7（`@better-auth/passkey`、email-otp）、Cloudflare D1、Amazon SES（メール送信）、Cloudflare Turnstile（任意）。

## ローカルで動かす

Node.js 22.13 以上と Docker Desktop（メール受信用の Mailpit を動かすため）が必要です。Docker を使わない方法は「Docker を使わない場合」を見てください。

```bash
npm install
```

```bash
cp .dev.vars.example .dev.vars
```

`.dev.vars` の `BETTER_AUTH_SECRET` に、次のコマンドの出力を入れます（`.dev.vars` がないまま `npm run dev` を実行した場合は、自動で作って値も入れます）。

```bash
openssl rand -base64 32
```

```bash
npm run dev
```

`npm run dev`（`scripts/dev.mjs`）は、次の順に行います。

1. Mailpit のコンテナを起動する（`compose.yaml`。`MAIL_TRANSPORT=mailpit` のとき）
2. ローカル D1 にマイグレーションを適用する（適用済みなら何もしない。`npm run migrate:local` と同じ）
3. 開く URL を表示し、アプリを起動する

- アプリ：http://localhost:8787
- 届いたメール（ログインコード・新しい端末の通知など）：http://localhost:8025

#### iPhone など、同じネットワークの端末から開く

`npm run dev` はアプリを同じネットワーク（Wi-Fi・有線）の端末からも開けるように起動し、起動時に URL を表示します。

```text
  Mac      : http://localhost:8787
  iPhone 等: http://<Mac の名前>.local:8787
           : http://192.168.x.x:8787
```

iPhone の Safari で `.local` か IP アドレスの URL を開きます（`localhost` はその端末自身を指すため、iPhone では使えません）。`BASE_URL` は `http://localhost:8787` のままでかまいません。`BASE_URL` が localhost のとき（ローカル開発）に限り、LAN 内のアドレス（プライベート IP と `*.local`）で来たリクエストはそのアドレスを `BASE_URL` として扱います（`src/dev-origin.ts`。本番では働きません）。

- メールのコードでのログイン・マイページなどは iPhone でもそのまま使えます。コードは Mac で http://localhost:8025 を開いて確認します（Mailpit はこの PC からだけ開けるようにしています）。
- **パスキー**は HTTPS か `localhost` でしか動かないため、iPhone の http では使えません。下の「パスキーを試す」のトンネルを使います。
- **LINE・Google** は、コールバック URL に LAN のアドレスを登録できないため、Mac の `localhost` で確かめます。
- 同じネットワークのほかの人からも開ける状態になります。公共の Wi-Fi などでは使わないでください。

メールは外部へは送られず、宛先が実在しないアドレスでも Mailpit の受信箱に届きます。料金はかかりません。Mailpit はアプリを止めても動き続けます。止めるときは次のコマンドを実行します（受信したメールは消えます）。

```bash
npm run mail:stop
```

以前の `.dev.vars` を使い回す場合は、`MAIL_TRANSPORT=mailpit` に書き換えてください（`console` のままだと Mailpit には届かず、ターミナルに出ます）。

LINE・Google は、`.dev.vars` に実際のチャネル・クライアントを入れ、コールバック URL に `http://localhost:8787/api/auth/callback/line`（google）を登録すると試せます。

#### Docker を使わない場合

```bash
npm run dev:nodocker
```

Mailpit を起動せず、ログインコードや通知メールの本文をターミナルに出します（`BASE_URL` が localhost のときだけ有効。iPhone から開いた場合も同じくターミナルに出ます）。

#### パスキーを試す

1. メールアドレスなどでログインし、マイページの「顔・指紋でログインできるようにする」で登録します。PC の Windows Hello（顔・指紋・PIN）や Mac の Touch ID がそのまま使えます。
2. ログアウトし、ログイン画面の「顔・指紋でログイン」を押します。

ログイン画面で QR コードが出るのは、その PC にこのサイトのパスキーがないときです。この QR はスマートフォンの標準カメラで読むもので、Google Authenticator などの認証アプリでは読めません（読むと失敗します）。また、`localhost` で作ったパスキーは `localhost` でしか使えません。スマートフォンで試すときは、HTTPS のトンネル（例：`cloudflared tunnel --url http://localhost:8787`）を使い、`.dev.vars` の `BASE_URL` を発行された `https://…` の URL にしてアプリを起動し直します。トンネルの URL は起動のたびに変わり、変わると登録済みのパスキーは使えなくなります。

### 確認

```bash
npm run typecheck
```

```bash
npm run test:e2e
```

`test:e2e` は、別ポート（8788）と別の保存先（`.wrangler/e2e`）で `wrangler dev` を起動し、20項目を順に確かめます。ふだんの `npm run dev` のデータには触れません。パスキーの確認には Playwright（Chromium）を使います。入っていなければその項目だけ省きます。入れる場合は次のとおりです。

```bash
npm i -D playwright
```

```bash
npx playwright install-deps chromium
```

確認する項目：セキュリティヘッダー、他サイトからのフォーム送信の拒否（403）、画面専用 API の直接呼び出しの拒否（404）、LINE・Google への転送先、メールのコードでの会員登録とコード誤り、再送の間隔、新しい端末の通知メールとマイページの警告、同じ端末では通知しないこと、10分経過後の本人確認と元の操作への復帰、API を直接呼んだときの拒否、メールアドレスの変更、ほかの端末のログアウト、最後のログイン方法を外せないこと、本人確認中に別の会員でログインしたときの中止、パスキーの登録・ログイン・本人確認・削除、退会時の関連データの削除。

## 本番環境に出す

初回だけ 1〜6 を行います。2回目からは `npm run deploy` だけです（D1 のマイグレーションを適用してからデプロイします）。

### 1. Cloudflare にログインし、D1 を作る

```bash
npx wrangler login
```

```bash
npx wrangler d1 create member-auth
```

出力された `database_id` を `wrangler.jsonc` の `d1_databases` に貼ります。

### 2. `wrangler.jsonc` の `vars` を本番の値にする

| 名前 | 内容 |
| --- | --- |
| `APP_NAME` | 画面とメールに出すサービス名 |
| `BASE_URL` | 公開する URL（例 `https://member.example.jp`）。末尾の `/` は付けない |
| `MAIL_TRANSPORT` | `ses`。空にするとメール機能（メールでのログイン・通知）を止める |
| `MAIL_FROM` | 送信元アドレス（SES で認証済みのドメイン） |
| `SES_REGION` | SES のリージョン（既定 `ap-northeast-1`） |
| `TURNSTILE_SITE_KEY` | Turnstile を使う場合のサイトキー。空なら使わない |
| `TERMS_URL`、`PRIVACY_URL` | 利用規約・プライバシーポリシーの URL。ログイン画面に「ログインすると…に同意したものとみなします」と表示する。空なら表示しない |

独自ドメインで公開する場合は、`wrangler.jsonc` に `"routes": [{ "pattern": "member.example.jp", "custom_domain": true }]` を足します。パスキーは `BASE_URL` のホスト名に結び付くため、公開後にドメインを変えると登録済みのパスキーが使えなくなります。

### 3. 秘密の値を登録する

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

```bash
npx wrangler secret put TURNSTILE_SECRET_KEY
```

`BETTER_AUTH_SECRET` は `openssl rand -base64 32` で作った新しい値にし、ローカルの値を使い回さないでください。変えると全員がログアウトされ、保存済みの OAuth トークンも読めなくなります。

### 4. 外部サービスの設定

- **LINE Developers**：「LINEログイン」チャネルを作り、コールバック URL に `{BASE_URL}/api/auth/callback/line` を登録します。メールアドレスの取得権限の申請は不要です（理由は下の「設計書からの変更点」）。一般の会員が使えるよう、チャネルを「公開済み」にします。
- **Google Cloud**：OAuth クライアント（ウェブアプリケーション）を作り、承認済みのリダイレクト URI に `{BASE_URL}/api/auth/callback/google` を登録します。OAuth 同意画面を「本番環境」にします。
- **Amazon SES**：送信元ドメインを認証（DKIM）し、サンドボックスを解除します。アクセスキーは `ses:SendEmail` だけを許可した IAM ユーザーで発行します。
- **Cloudflare Turnstile**（任意）：メールアドレスでのログイン画面のボット対策です。使うとその画面だけ外部の JavaScript を読み込みます。

### 5. デプロイ

```bash
npm run deploy
```

### 6. 本番で確かめる

ログイン画面を開き、LINE・Google・メールアドレスでそれぞれ会員登録・ログインできること、マイページでパスキーを登録できることを確かめます。ログは Cloudflare のダッシュボード（Workers & Pages → member-auth → Logs）で見られます。

## 画面と URL

| URL | 内容 |
| --- | --- |
| `/` | ログイン・会員登録 |
| `/login/email`、`/login/email/code` | メールアドレスでのログイン |
| `/mypage` | マイページ |
| `/link/{line\|google}`、`/unlink/{line\|google}` | ログイン方法の追加・解除（本人確認つき） |
| `/passkeys/add`、`/passkeys/{id}/delete` | パスキーの登録・削除（本人確認つき） |
| `/email/change` | メールアドレスの登録・変更（本人確認つき） |
| `/account/delete` | 退会（本人確認つき） |
| `/reauth` | 本人確認 |
| `/api/me` | ログイン中の会員の情報（JSON。未ログインは 401） |
| `/api/auth/*` | Better Auth（OAuth のコールバック、パスキーなど） |

## ファイル構成

| ファイル | 内容 |
| --- | --- |
| `src/index.ts` | 画面とルーティング、セキュリティヘッダー、本人確認の流れ、定期処理 |
| `src/auth.ts` | Better Auth の設定、10分ルールの確認、新しい端末の判定と通知 |
| `src/views.ts` | 画面の HTML と CSS |
| `src/client/passkey.client.js` | パスキーのブラウザ側処理（自前の JavaScript はこれだけ。Turnstile を使う場合は、メールアドレスでのログイン画面だけ外部のものも読み込む） |
| `src/mail.ts` | メールの文面と送信（本番は SES、ローカルは Mailpit かターミナル） |
| `src/throttle.ts` | コード送信などの回数制限 |
| `src/ua.ts` | 端末名・地域名・日時の表示 |
| `src/schema.ts` | 追加テーブル（`knownDevice`、`throttle`）の定義 |
| `migrations/` | D1 のマイグレーション |
| `src/dev-origin.ts` | ローカル開発で、iPhone など同じネットワークの端末から開いたときに `BASE_URL` をそのアドレスに合わせる |
| `scripts/dev.mjs` | `npm run dev` の中身（Mailpit・マイグレーション・URL 表示・`wrangler dev` の起動） |
| `scripts/generate-migration.mjs` | Better Auth の設定からマイグレーションを作る（`npm run migration:generate`） |
| `scripts/e2e.mjs` | ローカルでの通し確認 |
| `compose.yaml` | ローカル開発用の Mailpit（`npm run dev` で起動） |

Better Auth のプラグインや `src/schema.ts` を変えたら、`npm run migration:generate` で新しいマイグレーションを作り、`npm run migrate:local` で適用します。

## 設計書からの変更点・実装で決めたこと

- **LINE からはメールアドレスを受け取らない。** LINE のメールアドレスは「未確認」扱いです。Better Auth 1.7 は、未確認のアドレスと同じアドレスでメールのコードによるログインがあると、その会員の LINE 連携とログイン中の端末をすべて消します（乗っ取り対策）。LINE で登録した会員がメールでログインしただけで LINE ログインが消えるのを避けるため、LINE の会員には内部用アドレス（`line-…@noemail.invalid`）を割り当て、メールアドレスはマイページで確認コードを使って登録してもらいます。
- **ログイン中の端末の一覧は D1 を直接読む。** Better Auth の `list-sessions` は、ログインから `freshAge` を過ぎると使えないためです。
- **10分ルール。** `session.freshAge` を 600 秒にしています。Better Auth が自分で確かめない API（ログイン方法の追加、パスキーの削除、メールアドレスの変更）も、`hooks.before` で同じ基準で拒否します（`SESSION_NOT_FRESH`）。画面側では、拒否される前に本人確認画面へ回し、終わったら元の操作に戻します。本人確認の前のセッションは消します。
- **メールでのログインとメールアドレスの変更は画面（Hono）からだけ呼ぶ。** 回数制限（同じアドレスは60秒あけ、1時間に5回まで。同じ IP は1時間に30回まで）と Turnstile をかけるため、`/api/auth` の該当エンドポイントは `disabledPaths` で閉じています。
- **通知の対象。** 会員の最初の端末（会員登録した端末）は通知しません。通知メールは確認済みのメールアドレスにだけ送り、同じ会員には1時間に3通までです。
- **LINE での本人確認では自動ログインを止める**（`disable_auto_login`）。Google はアカウント選択画面を出しますが、パスワードの再入力までは求めません。
- **毎日 3:23（日本時間）に掃除する。** 期限切れのセッションと確認コード、古い回数制限の記録、400日使われていない端末の記録を消します。

## 運用メモ

- 通知メールの送信に失敗しても、ログイン自体は続きます（失敗はログに出ます）。ログインコードのメールが送れなかった場合は、画面にその旨を出します。
- `BASE_URL` が `https://` のとき、Cookie は `Secure` 付き（端末の識別 Cookie は `__Host-` 付き）になり、HSTS ヘッダーも付きます。
- LINE アプリ内のブラウザではパスキーが使えない場合があります。その場合は Safari や Chrome で開き直すよう画面に案内しています。

# 本番と運用

本番環境に出す手順と、運用のメモです。本番に届く操作は人だけが行います（索引は `README.md`）。

## 本番環境に出す

Cloudflare にログインが要る本番の操作（D1 の作成、秘密の登録、デプロイ、`--remote` の操作）は人だけが行います（Claude Code は permissions と共通フックで `wrangler login`・`wrangler auth` と、デプロイ・秘密の登録・本番の Worker と D1 を消す・戻す操作・本番のログ・`--remote` を拒否されている。拒否しているのは、`npm run deploy` と、wrangler の `login`・`auth`（トークンの表示、プロファイルの作成）・`deploy`（`deployments` を含む）・`versions`・`rollback`・`triggers`・`preview`・`secret`・`delete`・`d1 delete`・`d1 time-travel`・`r2 bucket`（R2 のバケットの操作）・`tail`（本番のログ）と `--remote` を含むコマンド。守り方の考えは `docs/dev-process.md` の「ガードの目的」）。Cloudflare の認証情報は、AI エージェントが動く端末にふだんは置きません。本番の操作の前に `npx wrangler login` し、終わったら必ず `npx wrangler logout` して、`npx wrangler whoami` で消えたことを確かめます。ログインしているあいだは、認証情報を AI エージェントと同じユーザーの権限で読めます。Cloudflare（wrangler と、ブラウザのダッシュボード）にログインする前に、AI エージェント（Claude Code・Codex・Copilot）のセッションと、常駐する AI の作業（Orca の作業者、PR を見張る作業、Claude Code の `/loop` など）を終了しておきます。AI エージェントの作業に戻るのは、「7. ログアウトする」が終わってからです。

以前に `wrangler login` したままの PC では、一度だけ、下の「7. ログアウトする」を行います。

初回だけ 1〜7 を行います。ログインしているあいだを短くするため、ログインが要らない 2（`wrangler.jsonc` の編集）と 4（外部サービスの設定）は、ログアウトしているあいだに行います。2回目からは、AI エージェントを終了してから、次の 2 つを行い、最後に「7. ログアウトする」をすべて行います（`npm run deploy` は D1 のマイグレーションを適用してからデプロイします。`wrangler login` の同意でブラウザのダッシュボードにもログインするので、7 の 1 も毎回行う）。

```bash
npx wrangler login
```

```bash
npm run deploy
```

`npm run deploy` は、最初に `node kit/deploy-check.mjs` で、手元に未コミットの変更が無く、最新の `origin/main` と同じで、そのコミットの `main` の ci（検査の ci ジョブと、各マージの検査・審査の記録を照合する audit ジョブ）が成功していることを確かめます。どれかが欠ければ、D1 のマイグレーションもデプロイも行わずに「デプロイを止めました」と出して止まります（#225）。直し方は次のとおりです。

| 止まった理由 | 直し方 |
| --- | --- |
| 未コミットの変更がある（未追跡のファイルも含む） | 本番に出す変更は PR にしてマージする。要らない変更は `git stash -u` などで片付ける |
| 手元が最新の `origin/main` と違う | `git switch main && git pull --ff-only` で最新にする |
| `main` の ci がまだ終わっていない | マージの直後の 2 分ほどは止まる。終わってから打ち直す |
| `main` の ci（ci か audit）が失敗した・無い | 打ち直しでは直らない。出力の URL で原因を確かめ、AI エージェントに直してもらう（`main` を直す PR をマージし、その ci の成功を待つ）。検査や審査の記録が無い PR を GitHub の画面でマージしたときと、画面で `main` に直接コミットしたときは、audit が失敗する |
| GitHub・origin を読めない | ネットワークと `gh auth status` を確かめる |

`npm run deploy` は、成功すると git の `deployed` タグを今のコミットに動かして origin に送り、AI エージェントはこのタグから `origin/main` までの差分で、デプロイが要るかを伝えます（`node kit/deploy-pending.mjs`。本番に出るファイルは `kit.config.json` の `deployPaths`）。

### 1. Cloudflare にログインし、D1 を作る

```bash
npx wrangler login
```

```bash
npx wrangler d1 create member-auth
```

続けて、アイコンの画像の置き場所（R2）を用意します（下の「アイコンの画像の置き場所」）。

出力された `database_id` を控え、ログアウトします（「7. ログアウトする」）。`database_id` は、2 で `wrangler.jsonc` の `d1_databases` に貼ります。

#### アイコンの画像の置き場所

会員のアイコン（`docs/rules.md`「ユーザーネームとアイコン」）は Cloudflare R2 に置き、Cloudflare Images で 512×512 の WebP に作り直します。バケットが無いとデプロイが失敗するので、アイコンの機能を含む版を初めてデプロイする前に、次を行います（2 回目からは要りません）。

1. ダッシュボードの R2 で、R2 の利用を始める（支払い方法の登録が要る。無料枠の範囲なら請求は無い）
2. バケットを作る（名前は `wrangler.jsonc` の `r2_buckets` と同じ）

   ```bash
   npx wrangler r2 bucket create member-auth-icons
   ```

バケットは公開しません（公開の URL も独自ドメインも設定しない）。画像は Worker が `/icons/<キー>.webp` で配信します。Images の変換は、Worker の `images` の設定（`wrangler.jsonc`）だけで使え、ダッシュボードでの設定は要りません。

費用と無料枠（料金は変わることがあるので、契約の前に Cloudflare の料金のページで確かめる。下は 2026-12 に開発の時点で把握していた値で、未確認）:

| サービス | 無料の範囲（月） | 超えたとき |
| --- | --- | --- |
| R2 | 保存 10GB、書き込みなど 100 万回、読み出し 1,000 万回。外への転送は無料 | 保存 1GB あたり約 0.015 ドルなど。アイコン 1 つは数十 KB なので、会員 10 万人でも数 GB |
| Images（変換） | 5,000 件 | 無料のプランでは変換できなくなる（会員には時間をおくよう案内し、前のアイコンを残す）。有料のプランにすると 1,000 件あたり約 0.5 ドル |

登録は同じ会員で 1 日 20 回までに抑えています。無料枠を使い切ると、その月のアイコンの登録・変更ができなくなります（表示は続きます）。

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

1 の `database_id` とここで直した `wrangler.jsonc` は、AI エージェントに PR にしてもらい、マージして `main` の ci が成功してから 5 のデプロイに進みます（未コミットのままや `main` に無い変更では、デプロイの前の確かめが止める）。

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

`wrangler login` は要りません。3 の前に済ませておきます（SES のサンドボックスの解除のように、審査を待つものがあるため）。Turnstile のサイトキーはブラウザの Cloudflare ダッシュボードで作るので、そのあいだも AI エージェントは止めておき、終わったらダッシュボードからログアウトします。

- **LINE Developers**：「LINEログイン」チャネルを作り、コールバック URL に `{BASE_URL}/api/auth/callback/line` を登録します。メールアドレスの取得権限の申請は不要です（理由は `docs/rules.md` の「設計書からの変更点」）。一般の会員が使えるよう、チャネルを「公開済み」にします。
- **Google Cloud**：OAuth クライアント（ウェブアプリケーション）を作り、承認済みのリダイレクト URI に `{BASE_URL}/api/auth/callback/google` を登録します。OAuth 同意画面を「本番環境」にします。
- **Amazon SES**（`MAIL_TRANSPORT=ses`）：送信元ドメインを認証（DKIM）し、サンドボックスを解除します。アクセスキーは `ses:SendEmail` だけを許可した IAM ユーザーで発行します。
- **XServer の SMTP**（初期設定は `MAIL_TRANSPORT=smtp`、`SMTP_PORT=465`）を使う場合は以下を確認します。
  1. 専用メールアカウントを作り、`MAIL_FROM` と手順 3 の `SMTP_USER` にそのメールアドレスを指定します。`SMTP_PASSWORD` は専用アカウントのパスワードです。ユーザーとパスワードは Secrets にだけ登録します。
  2. [サーバー情報のホスト名](https://www.xserver.ne.jp/manual/man_mail_setting.php)を `SMTP_HOST` に指定します。証明書の名前と一致することを確認します。ホストや送信元が未設定ならメール機能は無効です。
  3. [SMTP 認証のアクセス制限](https://www.xserver.ne.jp/manual/man_mail_smtpsecurity.php)を維持して試します。Workers の接続元によっては拒否されます。対象ドメインの他のメール利用者にも影響するので、一律に解除せず、安全に分離できない場合は別の送信経路を検討します。
  4. 公開前に管理者が検証用 Worker で、自分の宛先に画面から確認コードを送り、送信待ちのテスト通知も 5 分ごとの処理から送ります。TLS 接続後の AUTH PLAIN の成功、実受信、受信ヘッダーの SPF・DKIM・DMARC の判定を確認します。認証文字列や本文を記録せず、送信開始から SMTP の受付までと受信までを分けて測ります。遅延試験はダミーの SMTP で行い、タイムアウト時に送信処理がその場で再送しないことを確かめます。
  5. [送信数の目安](https://www.xserver.ne.jp/support/faq/service_mail_transmission_limit.php)は 1 時間 1,500 通、1 日 15,000 通です。契約条件を確認し、他用途・再送も含む直近 1 時間と 1 日の通数が各目安の 70% に達したら原因を調べます。送信量の増加、確認コードの遅延・不達、認証拒否が続く場合は専用の送信サービスへの移行を検討します。
- **Cloudflare Turnstile**（任意）：会員のメールアドレスでのログイン画面と、管理画面のログイン画面のボット対策です。使うとその画面だけ外部の JavaScript を読み込みます。

### 5. デプロイ

[認証から独立した公開案内](public-guide.md)のリンク確認と「[公開前に Cloudflare の防御を確かめる](#公開前に-cloudflare-の防御を確かめる)」の検証を済ませます。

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

3 の `auth list` に何も残っておらず、4 の `whoami` が「認証されていない」（`You are not authenticated`）と出れば、wrangler の認証情報は残っていません（`whoami` が見るのは今使っているプロファイルだけなので、3 と 4 の両方で確かめる）。WSL2 で、Windows 側（PowerShell など）でも `wrangler login` したことがあれば、Windows 側でも同じように確かめます（WSL2 から `/mnt/c/...` を通して読めるため）。すべて確かめてから、AI エージェントの作業に戻ります。

`whoami` がまだアカウントを表示するときや、誤りで終わるときは、消えるまで AI エージェントの作業に戻らず、次を確かめます。

- 環境変数か `.env` の類（`.env`・`.env.local`・`.env.<env>`・`.env.<env>.local`）に API トークン（`CLOUDFLARE_API_TOKEN`・`CLOUDFLARE_API_KEY` と `CLOUDFLARE_EMAIL`・旧い名前の `CF_API_TOKEN`・`CF_API_KEY`・`CF_EMAIL`）がある。`logout` はこれを消さず、トークンがあるあいだは保存済みのログインも消さない。ファイルなら消し、シェルの設定なら消して端末を開き直してから、もう一度 `logout` と `whoami` を行う
- `logout` がネットワークの誤りなどで途中で失敗した（画面に誤りが出る）。もう一度 `npx wrangler logout` する。何度やっても失敗するときは、`whoami` が表示する認証情報の場所（`Credentials are stored in: …`。Mac・WSL2 や設定で場所が違う）のファイルを人が消す。OS のキーチェーンに置く設定（`npx wrangler auth keyring`）なら、キーチェーンの wrangler の項目も消す。そのあと 3 と 4 で確かめる

## 公開前に Cloudflare の防御を確かめる

管理者が公開前に、ほかのサービスから隔離した検証用ゾーンと Worker で、ダミーの会員と管理下の宛先を使って少量ずつ試します。実環境で負荷試験はしません。変更前に経路、ルールの順序・条件・動作、通知先の設定名、戻せるバージョンを控えます。設定は一つずつ変え、次の順で確認します。

### 1. Workers Logs に残る情報を調べる

現行の `wrangler.jsonc` は `observability.enabled` だけを指定しています。検証用の設定では [Workers Logs](https://developers.cloudflare.com/workers/observability/logs/workers-logs/) の該当部分を次のように置き換えます。

```json
{
  "observability": {
    "enabled": true,
    "redact_query_string": true,
    "logs": { "enabled": true, "invocation_logs": false, "head_sampling_rate": 1 }
  }
}
```

- 正常な画面表示と、ダミーの `code`・`state` を付けた OAuth の戻りを試します。検証専用の処理でも、目印をクエリ、パス、Cookie、認証ヘッダー、本文に分けて入れ、固定文のログと未捕捉例外をそれぞれ発生させます。実際の秘密は使いません。
- 保存後の Logs で時刻を絞り、通常の呼び出しごとの自動ログがなく、試験用のログと例外が届いたことを確認します。各レコードを開き、基盤が付けたリクエスト情報や例外の詳細も含めて全項目を調べます。クエリ値の秘匿だけではパスやヘッダーは守れません。目印、IP、会員情報、認証情報が残らないことを確認します。ログ未着なら判定を保留します。
- 漏れがあれば公開を止め、該当の出力・収集を止めて閲覧を制限し、影響範囲と秘密の失効の要否を調べます。修正後に再試験し、検証専用の処理は取り除きます。

### 2. 公開経路を絞る

1. Workers & Pages で対象 Worker の Domains & Routes を開き、独自ドメイン、別名、ワイルドカードのルート、[workers.dev](https://developers.cloudflare.com/workers/configuration/routing/workers-dev/)、[Version URLs](https://developers.cloudflare.com/workers/configuration/previews/) を棚卸しします。各経路でゾーンの防御が適用されるか確認します。
2. 管理下の独自ドメインで HTTPS と下記の正常系を先に確認します。既存のパスキーのホスト名、`BASE_URL`、OAuth の戻り先を維持します。不要な別名・ルートだけを削除し、不要な場合は Wrangler 設定の最上位に `"workers_dev": false` と `"preview_urls": false` を明記します。画面だけで停止すると再デプロイで戻ることがあります。
3. 反映後と再デプロイ後に、停止対象からログイン画面や認証 API に到達できず、正規ホストからは使えることを確認します。必要な経路まで止まったら、保護を確認した経路だけを控えた設定に戻し、再度両方を試します。

### 3. 防御と通知を確認する

- ゾーンのセキュリティ設定で [Free Managed Ruleset](https://developers.cloudflare.com/waf/managed-rules/) の有効状態と、既存のスキップ条件に認証経路が入っていないかを確認します。誤遮断は Security Events で時刻・ルール・動作を照合します。表示には標本化があるため、全件数として扱いません。
- アカウントの Notifications で [HTTP DDoS Attack Alert](https://developers.cloudflare.com/ddos-protection/reference/alerts/) の対象ゾーンと管理者のメール受信先を確認し、未設定なら追加します。送信サービスと独立した宛先でテスト通知の受信時刻を確認します。試験機能がなければ未確認とし、攻撃を再現しません。この通知では個々の WAF 拒否は分かりません。
- Turnstile を使う場合はウィジェットに対象ホストを登録し、同じ組の `TURNSTILE_SITE_KEY`（手順 2）と `TURNSTILE_SECRET_KEY`（手順 3）を設定します。一方でも欠けると画面表示もサーバー検証も無効です。初回のメール送信で表示と成功を確認し、隔離環境で [テスト鍵](https://developers.cloudflare.com/turnstile/troubleshooting/testing/) の拒否例も試します。確認未完了の表示でメールが送られないことを確認します。再送にはこの検証がありません。検証先の障害や鍵の不一致でも失敗し得るため、画面だけで攻撃と判定しません。テスト鍵は公開に使いません。

### 4. 無料のレート制限を試す

[Rate Limiting](https://developers.cloudflare.com/waf/rate-limiting-rules/) の Free 枠はゾーンで 1 ルールです。既存の用途があれば上書きしません。候補は IP ごとに次の 4 パスを完全一致でまとめて数える設定です。

```text
http.request.uri.path in {"/login/email" "/login/email/resend" "/admin/login" "/admin/login/resend"}
```

ホストや HTTP メソッドで絞れません。送信の POST に加えて画面の GET・再表示、同じ出口 IP の別端末、同じゾーンの別ホストの同一パスも対象です。先に同一 IP の複数端末でこれらを試し、通常ピークに余裕を持たせて期間・回数・遮断時間を決めます。検証用ゾーンだけで一時的に低い回数にして少数の GET で遮断と解除後の回復を確認し、候補値に戻して再試験します。衝突する場合は再送だけに絞り、それでも影響があれば適用を見送ります。認証 API 全体には掛けず、D1 の宛先別・IP 別制限と Better Auth の制限も維持します。

### 判定と復旧

変更の前後でメール送信、待ち時間後の再送と照合、LINE・Google の往復、パスキーの登録とログインを試し、予期しない遮断やチャレンジがないことを確認します。問題があれば公開を保留し、追加した制限だけを無効化するか、原因となったルール・通知設定・鍵の組を直前の確認済み状態に戻します。正常系と拒否例、通知の再受信を確認します。

検証日時、対象環境、設定の版、制限値、各試験の期待結果と実績、復旧結果、未確認事項を記録します。鍵、受信先、ログ原文は転記しません。実際の設定・受信・保存内容は管理者が確認するまで未検証です。

## 運用メモ

ピーク時の応答時間と費用の見直しには[診断ログと匿名集計の追加負荷](overhead.md)を参照してください。 外部からの到達性は[ログイン画面の外形監視](login-monitor.md)で確認します。

- 通知メールの送信に失敗しても、ログイン自体は続きます（失敗はログに出ます）。確認コード（ログイン・本人確認・会員登録・メールアドレスの登録と変更のメール）が送れなかった場合は、画面にその旨を出します。そのため、これらの画面は送信が終わるまで応答を待ちます。確認コードの送信は 5 秒ほどで打ち切り、それまでに送れなければ送れなかったものとして扱います（送り先が応答しないときと、SES が 429・5xx を返したときの送り直しを含めて 5 秒ほど。送り直しは 2 回まで）。画面が待たない通知メールは打ち切らず、SES の 429・5xx を 10 回まで送り直します。SMTP の送信処理内では、確認コードも通知もその場で送り直しません（レンタルサーバーの 4xx は送信数の上限のことが多く、送り直すと悪化するため）。確認コードのメールは同じく 5 秒ほどで打ち切り、通知メールも、応答しないサーバーで止まり続けないよう 30 秒で打ち切ります。送信待ちに保存した通知は別途再試行します。受付後に接続が切れると成否が分からず、再試行で重複する可能性があります。
- メールアドレスの登録・変更では、ほかの会員が使っているアドレスにはコードを送らないので、送るアドレスより早く応答します。応答時間の差から、そのアドレスが使われているかを推測できます（すでにいる会員が `/onboarding` でメールアドレスを登録するときは、その場で「すでに別の会員情報で使われています」と出します。どちらも `docs/security.md` の「残る危険」で受け入れています）。回数制限（アドレスごと・IP アドレスごと）で、試せる回数を抑えています。
- `BASE_URL` が `https://` のとき、Cookie は `Secure` 付き（端末の識別 Cookie は `__Host-` 付き）になり、HSTS ヘッダーも付きます。
- LINE アプリ内のブラウザではパスキーが使えない場合があります。その場合は Safari や Chrome で開き直すよう画面に案内しています。

### 最初のサービス管理者を招待するとき

2 人目からは管理画面（`/admin/admins`）で招待します。最初の 1 人だけ、人が本番の D1 に招待を足します（メールアドレスは小文字で書く）。招待のメールは送られないので、7 日以内に `/admin` を開き、「はじめて使う方」にそのメールアドレスを入力して、届いたコードを入れ、パスキーを登録します。

```sh
npx wrangler d1 execute DB --remote --command "INSERT INTO adminUser (id, name, email, emailVerified, joinedBefore, inviteExpiresAt, createdAt, updatedAt) VALUES (lower(hex(randomblob(16))), '<メールアドレス>', '<メールアドレス>', 0, 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '+7 days'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) ON CONFLICT (email) DO UPDATE SET inviteExpiresAt = excluded.inviteExpiresAt"
```

7 日を過ぎてしまったら、同じコマンドをもう一度流すと、期限が延びます。1 人だけだと、パスキーを失くしたときに画面から戻せません。早めに 2 人目を招待します。

### 管理者が全員入れなくなったとき

パスキーを失くした管理者は、ほかの管理者が管理画面の「パスキーをやり直す」で戻します。ほかに入れる管理者がいないときだけ、人が本番の D1 でパスキーとログイン状態を消します（失くした端末がログイン中のことがあるため）。本人は、7 日以内に、はじめて使うときと同じ手順で登録し直します。この操作は画面の「操作の記録」に残らないので、日時と理由を別に控えます。

```sh
npx wrangler d1 execute DB --remote --command "UPDATE adminUser SET inviteExpiresAt = strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '+7 days'), joinedBefore = 1 WHERE email = '<メールアドレス>'; DELETE FROM adminPasskey WHERE userId = (SELECT id FROM adminUser WHERE email = '<メールアドレス>'); DELETE FROM adminSession WHERE userId = (SELECT id FROM adminUser WHERE email = '<メールアドレス>')"
```

### 不適切なアイコンを消すとき

管理機能ができるまでは、人が本番の R2 と D1 を直します（本番に届くコマンドは人が実行する）。配信の画像は、見るたびに確かめ直させているので、消せばすぐに見られなくなります。

`icon.delete_failed` の `icon_key`（英数字・`_`・`-` の43文字）は公開画像の削除に失敗したときの復旧用です。下の 1 で現行の参照がないことを確かめた場合だけ、2 で消します。参照が残っていれば自動的に消さず、削除の再操作を確認します。キーから画像が見られるため、ログの閲覧を運営担当者に限定し、問い合わせや Issue に転載しません。ログが欠けると回収漏れがあり得ます。`icon.draft_delete_failed` は非公開のためキーを記録しません。日次の掃除の実行結果と `cleanup.failed` の有無を確認します。

1. 画像の URL（`/icons/<キー>.webp`）から、キーの会員を確かめる

   ```sh
   npx wrangler d1 execute DB --remote --command "SELECT id, username, iconKey FROM user WHERE iconKey = '<キー>'"
   ```

2. 画像を消す

   ```sh
   npx wrangler r2 object delete member-auth-icons/icons/<キー>.webp --remote
   ```

3. 会員のアイコンを未設定にする（人の形の既定のアイコンに戻る）

   ```sh
   npx wrangler d1 execute DB --remote --command "UPDATE user SET iconKey = NULL, updatedAt = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE iconKey = '<キー>'"
   ```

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

### 確認コードの異常の通知

確認コードの送信と照合の結果を、要求ごと・処理ごとに 1 点だけ Workers Analytics Engine のデータセット `member_auth_code_metrics` に書きます（`src/infra/security-metrics.ts`。#267）。成功も数えるので、件数と率の両方を出せます。宛先・IP アドレス・会員 ID・コードは書きません。書けなくても画面の結果は変わらず、ログに `metrics.write_failed` が出ます。

| 列 | 値 |
| --- | --- |
| `index1`・`blob1` | `code.send`（送信）か `code.verify`（照合） |
| `blob2` | 送信は `sent`・`recent`（再送待ち）・`limited`（上限）・`failed`（送信の障害）。照合は `success`・`mismatch`・`expired`・`limited`（間違えすぎ）・`failed`（処理の障害）・`unknown` |
| `blob3`・`double1` | `BASE_URL` のホスト名（環境の区別）と、件数 1 |

通知は Cloudflare の [Monitors](https://developers.cloudflare.com/notifications/monitors/)（**Alerts** → **Monitors**）で、データセット `events.analyticsEngine.member_auth_code_metrics` を評価して出します。Cloudflare が送るので、確認コードと同じ SMTP の障害でも届きます。宛先は XServer 以外の管理者のアドレスにします。この SQL API の `COUNT` には標本の重みが自動でかかります（Analytics Engine 専用の SQL API で数えるときは `SUM(_sample_interval)` を使います）。Free プランの目安は書き込み 1 日 10 万点、読み取り 1 日 1 万回で、現時点では課金されません（[料金](https://developers.cloudflare.com/analytics/analytics-engine/pricing/)）。Monitors は、このアカウントでプランを変えずに作成できることを、人がダッシュボードで確かめました（2026-12-18。#267）。

公開前に人が作る Monitors（数値は初期値。公開後 2 週間の実績で見直し、変えた値と理由をここに書きます）:

| 目的 | 方式と条件 |
| --- | --- |
| 送信の障害 | SLO。悪い件数は `blob2 = 'failed'`、全体は `blob1 = 'code.send'`。目標 95%、最小件数 5 |
| 照合の処理の障害 | しきい値。`blob1 = 'code.verify' AND blob2 = 'failed'` が 15 分で 1 件以上 |
| 総当たり・大量送信の兆候 | 異常検知（増加）。`blob2 IN ('mismatch', 'limited')` の件数。最小件数 20 |
| 計測の停止 | しきい値。`blob1 = 'code.send'` が 24 時間で 0 件（利用が無い日も知らせる）。Workers Logs の `metrics.write_failed` も見る |

どれも `WHERE accountTag = '<アカウント ID>' AND blob3 = '<本番のホスト名>'` を付けます。同じ異常の通知が続かないよう、再通知の間隔は 6 時間にします。復旧の知らせが届くかは試験で確かめ、届かなければダッシュボードで状態を見ます。試験は検証用の Worker で、違うコードを続けて入れる・送信を失敗させるなどして異常を起こし、通知が届くこと、止めたあとに戻ること、Monitors の件数が入れた回数と合うこと（標本補正）を確かめ、結果を Issue に残します。

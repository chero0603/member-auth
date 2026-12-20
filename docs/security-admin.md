# 管理画面の守り

サービス管理者の画面と URL、守りです（索引は `README.md`、規則は `docs/rules.md`「サービス管理者」）。すべてのルートに共通する守り（ヘッダー、ほかのサイトからの送信の拒否、ログ、Cookie の属性）は `docs/security.md` と同じです。

## 画面と URL

| URL | 内容 |
| --- | --- |
| `/admin/login`、`/admin/login/code`、`/admin/passkey` | サービス管理者のログイン（メールのコードのあと、パスキーの登録か確認） |
| `/admin`、`/admin/admins`、`/admin/log` | 管理画面の入口、管理者の招待・停止・パスキーのやり直し（本人確認つき）、操作の記録 |
| `/admin/api/auth/passkey/*` | サービス管理者のパスキーの登録と確認（Better Auth。この 4 つだけを開く） |

## 登録・認証の守り

- 会員とは、テーブル・Cookie の名前・API の経路を分けます（`src/infra/admin-auth.ts`）。セッションは別のテーブルから引くので、会員の Cookie を管理者の名前に付け替えても通りません（e2e「会員と管理者のログイン状態は、互いに使えない」）。
- 管理の操作ができるのは、パスキーまで確かめたセッションだけです。判定は `src/domain/admin.ts` の `adminStep` の 1 か所に置き、画面は `requireAdmin` を通します。
- メールのコードだけのログインでは、2 つ目のパスキーを足せません（足せると、確認をすり抜けられるため）。
- コードの送信回数は、送り元の IP アドレスとメールアドレスの組ごとに数えます（1 時間 5 通。送り元ごとの 30 通の上限もあります）。宛先だけで数えると、他人が上限まで使い切って管理者をログインできなくできるためです。Turnstile（設定したとき）は最初の送信にかかります。
- 残る危険: 多くの IP アドレスを使う人は、管理者のアドレスに多くのコードを送れます。送り直すと前のコードは使えなくなるので、続けられるとログインしにくくなります。コードが漏れても、パスキーが無ければ管理の操作はできません。
- 残る危険: 会員の画面と同じオリジンなので、会員の画面にスクリプトを差し込まれると、ログイン中の管理者の操作に及びます。CSP で自分のスクリプトだけを許して抑えています。別ドメインへの分離は、公開ドメインが決まってから検討します。

### ルートごとの値・メール・ログ・Cookie

| ルート | 受け取る値 | 返す値（画面・転送先） | 送るメール | ログ | 置く Cookie |
| --- | --- | --- | --- | --- | --- |
| `GET` `/admin/login` | なし | 管理者のメールアドレスの入力画面 | なし | なし | なし |
| `POST` `/admin/login` | メールアドレス、Turnstile のトークン | `/admin/login/code` へ（管理者でないアドレスでも同じ） | 認証コード（参加済みか期限内の招待のアドレスだけ） | `code.send_failed`（画面には出さない） | `admin_otp_email`（暗号化） |
| `GET` `/admin/login/code` | なし | コードの入力画面（アドレスは伏せ字） | なし | なし | なし |
| `POST` `/admin/login/resend` | なし | コードの入力画面 | 認証コード（同上） | `code.send_failed`（画面には出さない） | なし |
| `POST` `/admin/login/verify` | コード | `/admin/passkey` へ。誤りはコードの入力画面（管理者でないアドレスでも同じ応答） | なし | なし | 管理者のセッション（パスキーの確認前）。`admin_otp_email` を消す |
| `GET` `/admin/passkey` | `?next`（`/admin` の下のパスだけ） | パスキーの登録か確認の画面 | なし | なし | なし |
| `GET` `POST` `/admin/api/auth/passkey/:operation{generate-register-options\|verify-registration\|generate-authenticate-options\|verify-authentication}` | パスキーの応答 | Better Auth の応答。メールのコードで確かめた本人だけ（ほかは 401）。登録はパスキーが無いときだけ（あれば 403） | なし | なし（5xx は共通の診断ログ） | チャレンジの Cookie、管理者のセッション（パスキーの確認済み。前のものは消す） |
| `POST` `/admin/logout` | なし | `/admin/login` へ | なし | なし | 管理者のセッションを消す |
| `GET` `/admin` | なし | 管理画面の入口（自分のアドレス） | なし | なし | なし |
| `GET` `/admin/admins` | `?done`（決まったコードだけを文に引く） | 管理者の一覧（メールアドレス・状態・ID）。本人確認つき | なし | なし | なし |
| `POST` `/admin/admins/invite` | メールアドレス | `/admin/admins` へ | 招待（リンクなし） | 通知の失敗は共通のイベント | なし |
| `POST` `/admin/admins/:id/:operation{cancel\|disable\|reset-passkey}` | 対象の ID | `/admin/admins` へ | なし | なし | なし |
| `GET` `/admin/log` | `?page` | 操作の記録（操作した管理者のアドレス・日時・操作・対象の ID） | なし | なし | なし |

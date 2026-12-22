# 事業者の画面の守り

事業者スタッフの画面と URL、守りです（索引は `README.md`、規則は `docs/rules.md`「事業者とスタッフ」）。すべてのルートに共通する守り（ヘッダー、ほかのサイトからの送信の拒否、ログ、Cookie の属性）は `docs/security.md` と同じです。

## 画面と URL

| URL | 内容 |
| --- | --- |
| `/staff/login`、`/staff/login/code` | スタッフのログイン（パスキーかメールのコード） |
| `/staff`、`/staff/t/:id` | 所属している事業者と届いている招待、事業者の画面（代表者・管理者はスタッフの管理） |
| `/staff/passkey` | パスキーの登録（ログインから 10 分以内） |
| `/staff/api/auth/passkey/*` | スタッフのパスキーの登録とログイン（Better Auth。この 4 つだけを開く） |

## 登録・認証の守り

- 会員・サービス管理者とは、テーブル・Cookie の名前・API の経路を分けます（`src/infra/staff-auth.ts`）。会員・管理者の Cookie では事業者の画面を開けず、名前を付け替えても通りません（e2e `13-tenants`）。
- 事業者・所属・招待は、Better Auth の `organization` プラグインの標準のテーブルと参加の処理を使います。スタッフが自分で事業者を作ることはできません。事業者の作成と代表者の招待は、サービス管理者の画面からだけ行います。
- メールのコードを送るのは、スタッフのアカウントがある人と、停止されていない事業者の期限内の招待がある人だけです。ほかのアドレスにも同じ応答を返し、コードは送りません（管理画面と同じ部品、`src/http/code-login.ts`）。
- 招待で参加できるのは、招待されたアドレスでログインした本人が、期限（7 日）内の参加待ちの招待を使うときだけです（プラグインが確かめる）。停止中の事業者の招待では参加できません。
- 事業者の画面は、開くたびに所属と事業者の停止を確かめます（`src/domain/tenant.ts` の `canOpenTenant`）。停止するとログイン中のスタッフもすぐ使えません。
- スタッフの管理は、操作する人の役割と相手の役割から `src/domain/tenant.ts` の `canManageStaff`・`canChangeStaff` で判定し、通ったものだけ Better Auth の API を呼びます。プラグインも、招待・役割の変更・解除では同じ規則（担当者は扱えない、管理者は代表者に触れない、最後の代表者は外せない）で確かめ直します。ただし招待の取り消しでは、プラグインは取り消す招待の役割を確かめないので、`canManageStaff` だけが守ります（`cancelInvitation` を呼ぶ経路を足すときは、必ずこれを通す）。最後の代表者は、DB のトリガー（`migrations/0001_init.sql` の `tenantMember_keep_owner_on_update`・`tenantMember_keep_owner_on_delete`）でも外せません。
- 操作の対象（スタッフ・招待）は、URL の事業者のものだけから探します。ほかの事業者の ID を入れても見つからず、何もしません（e2e `14-staff`）。
- 残る危険: スタッフの管理の操作の記録は、Better Auth の操作が済んだあとに書くので、記録の書き込みだけが失敗すると、操作だけが残ります。
- 残る危険: 招待されたメールを読める人は、本人として参加できます（会員のメールでのログインと同じ）。参加したあとで気づいたら、サービス管理者が事業者を停止します。
- 残る危険: 会員の画面と同じオリジンなので、会員の画面にスクリプトを差し込まれると、ログイン中のスタッフの操作に及びます。CSP で自分のスクリプトだけを許して抑えています。

### ルートごとの値・メール・ログ・Cookie

| ルート | 受け取る値 | 返す値（画面・転送先） | 送るメール | ログ | 置く Cookie |
| --- | --- | --- | --- | --- | --- |
| `GET` `/staff/login` | `?next`（`/staff` の下のパスだけ） | パスキーでのログインと、メールアドレスの入力画面 | なし | なし | なし |
| `POST` `/staff/login` | メールアドレス、Turnstile のトークン | `/staff/login/code` へ（コードを使えないアドレスでも同じ） | 認証コード（アカウントか使える招待がある人だけ） | `code.send_failed`（画面には出さない） | `staff_otp_email`（暗号化） |
| `GET` `/staff/login/code` | なし | コードの入力画面（アドレスは伏せ字） | なし | なし | なし |
| `POST` `/staff/login/resend` | なし | コードの入力画面 | 認証コード（同上） | `code.send_failed`（画面には出さない） | なし |
| `POST` `/staff/login/verify` | コード | `/staff` へ（はじめての人はアカウントができる）。誤りはコードの入力画面（コードを使えないアドレスでも同じ応答） | なし | なし | スタッフのセッション。`staff_otp_email` を消す |
| `GET` `POST` `/staff/api/auth/passkey/:operation{generate-register-options\|verify-registration\|generate-authenticate-options\|verify-authentication}` | パスキーの応答 | Better Auth の応答。登録はログインから 10 分以内の本人だけ | なし | なし（5xx は共通の診断ログ） | チャレンジの Cookie、スタッフのセッション |
| `POST` `/staff/logout` | なし | `/staff/login` へ | なし | なし | スタッフのセッションを消す |
| `GET` `/staff` | `?done`（決まったコードだけを文に引く） | 自分のアドレス、所属している事業者（役割・停止中）、参加できる招待 | なし | なし | なし |
| `POST` `/staff/invitations/:id/accept` | 招待の ID | `/staff` へ（使えない招待は失敗の案内） | なし | なし | なし |
| `GET` `/staff/t/:id` | 事業者の ID、`?done`（決まったコードだけを文に引く） | 事業者の名前と自分の役割。代表者・管理者には、スタッフ（メールアドレス・役割）と参加待ちの招待。所属していないか停止中なら 404 | なし | なし | なし |
| `POST` `/staff/t/:id/invite` | メールアドレス、役割 | `/staff/t/:id` へ | スタッフへの招待（リンクなし） | 通知の失敗は共通のイベント | なし |
| `POST` `/staff/t/:id/invitations/:invitationId/cancel` | 招待の ID（その事業者の参加待ちだけ） | `/staff/t/:id` へ | なし | なし | なし |
| `POST` `/staff/t/:id/members/:memberId/:operation{role\|remove}` | 所属の ID（その事業者のものだけ）、役割（変更のとき） | `/staff/t/:id` へ | なし | なし | なし |
| `GET` `/staff/passkey` | なし | パスキーの登録の画面。ログインから 10 分を過ぎていれば `/staff/login` へ | なし | なし | なし |

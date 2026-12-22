# 登録・認証の守り

会員の画面と URL と、会員登録・認証の流れを情報漏えいの観点で調べた結果です（索引は `README.md`）。

## 画面と URL

| URL | 内容 |
| --- | --- |
| `/` | ログイン・会員登録 |
| `/login/email`、`/login/email/code` | メールアドレスでのログイン（会員がいなければ、会員を作らずに `/signup` へ） |
| `/signup`、`/signup/verify`、`/signup/resend`、`/signup/cancel` | 新規登録（必須の情報の入力、メールアドレスの確認コードとその再送、登録をやめる）。会員は、そろって確かめられた時点で作る |
| `/onboarding`、`/onboarding/verify` | すでにいる会員で足りない項目の入力と、メールアドレスの確認コード |
| `/phone/change` | 電話番号の登録・変更（本人確認つき。確認コードは送らない） |
| `/public-profile`、`/mypage/public-profile`、`/signup/icon` | 本人のユーザーネームとアイコンの設定・変更・削除 |
| `/icons/{キー}.webp` | アイコンの画像（推測できない URL。ログインしていなくても見える） |
| `/profile` | お名前（セイ・メイを含む）の変更（本人確認つき） |
| `/mypage`、`/mypage/customer` | マイページとお客様情報の編集（編集は本人確認つき） |
| `/link/{line\|google}`、`/unlink/{line\|google}` | ログイン方法の追加・解除（本人確認つき） |
| `/passkeys/add`、`/passkeys/{id}/delete` | パスキーの登録・削除（本人確認つき） |
| `/email/change` | メールアドレスの登録・変更（本人確認つき） |
| `/account/delete` | 退会（本人確認つき） |
| `/help/recovery` | メールアドレス・電話番号が使えなくなった方への案内（ログインしていなくても開ける。ログイン画面とメールアドレスでのログインの画面からリンク） |
| `/reauth` | 本人確認 |
| `/api/me` | ログイン中の会員の情報（JSON。未ログインは 401）。ユーザーネームとアイコンの URL（`iconUrl`）（どちらも未設定なら `null`）・氏名とその読み（セイ・メイ）・電話番号と、会員登録の手続きが済んでいるか（`onboarded`）を含む。契約などの前に `onboarded` を確かめる |
| `/api/auth/*` | Better Auth（OAuth のコールバック、パスキーなど） |
| `/admin/*` | サービス管理者の画面（`docs/security-admin.md`） |
| `/staff/*` | 事業者スタッフの画面（`docs/security-staff.md`） |

## 登録・認証の守り

会員登録・ログイン・本人確認・連絡先の変更・回復の流れ全体を、情報漏えいの観点で調べた結果です（#95）。拠り所は OWASP ASVS 5.0（認証・セッション・個人情報の章）、WSTG（Identity Management・Authentication のテスト）、Cheat Sheet（Authentication、Session Management）です。ルートを足したら、下の表にも書きます（`test/routes-doc.test.ts` が書き忘れを止めます）。

### ルートごとの値・メール・ログ・Cookie

どのルートにも共通すること:

- 表の「ログ」はルート固有の項目です。「なし」でも、5xx 応答は共通の `http.failed`（原因を記録済みなら重複させない）、通知の失敗は通知処理のイベントで記録します。`/api/auth/*` の例外は better-call の標準エラー出力に渡さず、API 固有の応答と転送は維持します。
- HTML と JSON の応答には `Cache-Control: no-store`、すべての応答にセキュリティのヘッダー（CSP・`X-Frame-Options`・`Referrer-Policy` など。`src/http/headers.ts`）を付けます
- POST は、ほかのサイトからの送信を拒否します（`hono/csrf`。`src/app.ts`）
- 診断ログは固定イベントの JSON（UTF-8 で 1 KiB 以内）。HTTP と cron ごとにサーバーで `operation_id` を作り、非同期処理は親と同じ ID で `phase` を `background` に分けます。処理ごとに先着4種類を各1回、抑えた追加分を `log.summary` にまとめます。公開画像の削除失敗だけは毎回、復旧用の `icon_key` を残します（`docs/production.md`「不適切なアイコンを消すとき」）。下書きキー、URL、宛先、本文、秘密、例外の詳細は記録しません。Better Auth の標準ログは無効です。ローカルのダミー送信 `[mail]` は別です。ログ障害でも処理を続けるので監査証跡には使えません。基盤側の付加情報・自動ログは別に公開前の確認が必要です
- 会員本人の操作は、成功したときだけ操作の記録（`auditLog`）に端末名つきで残します（表の「ログ」の「記録」）。ログインと Better Auth の API での変更は `src/infra/member-audit.ts` が、メールアドレス・電話番号の変更は画面が書きます。書けなくても操作は止めず `audit.write_failed` を出します。IP アドレス・連絡先・お名前・User-Agent そのものは残しません
- Cookie はすべて `HttpOnly`・`SameSite=Lax`、https では `Secure` です。画面をまたいで覚える値は暗号化し（`src/http/cookies.ts`。中身は利用者にも読めない）、そのほかは乱数です

| ルート | 受け取る値 | 返す値（画面・転送先） | 送るメール | ログ | 置く Cookie |
| --- | --- | --- | --- | --- | --- |
| `GET` `/` | `?error`・`?done`（決まったコードだけを文に引く） | ログイン画面。ログイン中は `/mypage`（`?error=signup_busy` なら、登録が済んだか処理中かの案内の画面）、`?error=SIGNUP_REQUIRED` は `/signup` へ | なし | なし | なし |
| `POST` `/login/:provider{line\|google}` | なし | LINE・Google の認可の画面へ | なし | なし | Better Auth の state（OAuth の照合） |
| `POST` `/logout` | なし | `/` へ | なし | 記録（ログアウト） | セッションを消す |
| `GET` `POST` `/login/email` | メールアドレス、Turnstile のトークン | コードの画面へ（会員の有無で変わらない） | 認証コード（会員の有無を問わず。回数制限） | なし | `otp_email`（暗号化・10 分） |
| `GET` `/login/email/code` | なし | コードの画面（宛先は伏せる） | なし | なし | なし |
| `POST` `/login/email/resend` | なし | コードの画面と再送の案内 | 認証コード | なし | なし |
| `POST` `/login/email/verify` | 確認コード | 会員なら `/mypage`、いなければ会員を作らずに `/signup` | 新しい端末の通知（会員で、初めての端末のとき） | 会員なら記録（ログイン） | セッション・端末（`mdev`）、登録の途中（`signup`。乱数で、D1 にはハッシュ） |
| `GET` `POST` `/signup` | 姓・名・セイ・メイ・電話番号（確かめたアドレスが無ければメールアドレスも）、任意の公開名・画像・解除指定・表示した一時画像の識別用ハッシュ | 一時画像を引き継ぐときは画面と保存中の画像が一致するか確認する。画像は登録ごとに20回まで。変換後のWebPのみR2の非公開領域に置き、登録完了後に別のキーで公開。残った一時画像は作成から2時間経過後の日次処理で回収。入力の画面。完了なら `/mypage?done=registered`、コードが要れば `/signup/verify`、途中の情報が無い・期限切れならログイン画面、登録を完了する処理が先に受け付けていれば `/?error=signup_busy` | 完了なら確認済みメールアドレスへ会員登録完了通知。コードが要るときは、認証コードか、会員のアドレスならお知らせ | 完了なら記録（ログイン） | 完了ならセッション・端末を置く（`signup` は済んだ印を指したまま、切れるまで残る） |
| `GET` `/signup/verify` | なし | コードの画面（宛先は伏せる。会員の有無で変わらない） | なし | なし | なし |
| `POST` `/signup/resend` | なし | コードの画面と再送の案内 | 認証コードかお知らせ | なし | なし |
| `POST` `/signup/verify` | 確認コード | 完了なら `/mypage?done=registered`、確かめるあいだに同じアドレスの会員ができたら `/?error=signup_registered` | 完了なら確認済みメールアドレスへ会員登録完了通知 | 完了なら記録（ログイン） | セッション・端末を置く（`signup` は同上） |
| `POST` `/signup/cancel` | なし | `/?done=signup_cancelled`。登録を完了する処理が先に受け付けていれば `/?error=signup_busy` | なし | なし | `signup` を消す |
| `GET` `POST` `/onboarding` | すでにいる会員で足りない項目 | 入力の画面。済めば `/mypage?done=registered`、メールアドレスを登録するなら `/onboarding/verify` | 必須項目がそろったら確認済みメールアドレスへ会員登録完了通知、メールアドレスの確認コード | なし | `onboard`（暗号化・10 分） |
| `GET` `/onboarding/verify` | なし | コードの画面（宛先は伏せる） | なし | なし | なし |
| `POST` `/onboarding/resend` | なし | コードの画面と再送の案内 | 確認コード | なし | `onboard` |
| `POST` `/onboarding/verify` | 確認コード | `/mypage?done=registered` | 完了なら確認済みメールアドレスへ会員登録完了通知 | なし | `onboard` を消す |
| `GET` `/mypage` | `?done`・`?error`（決まったコードだけ）・`?edit=customer` | マイページ（本人の情報だけ）。最近の操作（本人と運営の操作。運営は管理者と理由を出さず「運営」と出す）。編集時は本人確認後に同じページで入力 | なし | なし | 編集時は `reauth_intent`（ログインから 10 分を過ぎたとき。暗号化） |
| `POST` `/mypage/customer` | 姓・名・セイ・メイ・電話番号・編集開始時の値のハッシュ | 本人確認後に一括更新し `/mypage?done=customer#customer` へ。入力不備・重複・回数超過・競合は更新せず 400 | 実際に変更した場合だけ会員情報変更通知を1通 | 電話番号を変えたら記録（電話番号の変更） | `reauth_intent` |
| `POST` `/sessions/revoke-others` | なし | `/mypage?done=revoked` | なし | 記録（ほかの端末のログアウト） | なし |
| `GET` `/reauth` | なし | 本人確認の画面（本人のログイン方法だけ） | なし | なし | なし |
| `GET` `/reauth/cancel` | なし | 元の画面へ | なし | なし | `reauth_intent` を消す |
| `POST` `/reauth/:provider{line\|google}` | なし | LINE・Google の認可の画面へ | なし | なし | Better Auth の state |
| `POST` `/reauth/email` | なし | コードの画面（宛先は本人の確認済みのアドレスだけ） | 認証コード | なし | なし |
| `POST` `/reauth/email/verify` | 確認コード | `/reauth/done` | なし | 記録（ログイン） | 新しいセッション |
| `GET` `/reauth/done` | なし | 続きの画面へ（決まったパスだけ。別の会員なら操作しない） | なし | なし | `reauth_intent` を消す |
| `GET` `/public-profile` | なし | マイページの公開プロフィールへ転送 | なし | なし | なし |
| `POST` `/mypage/public-profile` | ユーザーネーム・画像（10MB まで）・削除指定 | 本人の名前と画像をまとめて変更。削除時はD1の一括更新後に画像を消し、消せなければ後続の編集を上書きしない条件で元に戻して 503。入力不備 400、上限超過 429、変換サービスの障害 503 | 実際に変更した場合だけ会員情報変更通知を1通 | 画像処理の障害、消せなかった画像のキー | なし |
| `GET` `/signup/icon` | なし | 有効な登録途中の Cookie に対応する一時画像だけを返す。保存禁止。無ければ 404 | なし | なし | なし |
| `GET` `/icons/:file{[A-Za-z0-9_-]{43}\.webp}` | キー | アイコンの画像（ログインは要らない。無ければ 404。`Cache-Control: no-cache` と、キーを値にした `ETag`。確かめ直しで変わっていなければ 304） | なし | なし | なし |
| `GET` `POST` `/profile` | 姓・名・セイ・メイ | 入力の画面、`/mypage?done=profile` | 実際に変更した場合だけ会員情報変更通知 | なし | `reauth_intent`（ログインから 10 分を過ぎたとき。暗号化） |
| `GET` `POST` `/phone/change` | 電話番号 | 入力の画面、`/mypage?done=phone` | 成功した場合は会員情報変更通知 | 記録（電話番号の変更） | `reauth_intent` |
| `GET` `POST` `/email/change` | 新しいメールアドレス | コードの画面へ | 新しいアドレスに確認コード（ほかの会員のアドレスには送らない） | なし | `change_email`（暗号化・10 分）、`reauth_intent` |
| `GET` `/email/change/code` | なし | コードの画面（宛先は伏せる） | なし | なし | なし |
| `POST` `/email/change/resend` | なし | コードの画面と再送の案内 | 確認コード | なし | なし |
| `POST` `/email/change/verify` | 確認コード | `/mypage?done=email` | 前のアドレスに不正検知通知（新しいアドレスは伏せる）、新しいアドレスに変更完了通知 | 記録（メールアドレスの変更） | `change_email` を消す |
| `GET` `POST` `/link/:provider{line\|google}` | なし | 確認の画面、LINE・Google の認可の画面へ | 連携成功後に会員情報変更通知 | なし | Better Auth の state、`reauth_intent` |
| `GET` `POST` `/unlink/:provider{line\|google}` | なし | 確認の画面、`/mypage?done=unlinked` | 解除成功後に会員情報変更通知 | 記録（LINE・Google の解除） | `reauth_intent` |
| `GET` `/passkeys/add` | なし | パスキーの登録の画面（登録は `/api/auth/passkey/*`） | なし | なし | `reauth_intent` |
| `GET` `POST` `/passkeys/:id{[A-Za-z0-9_-]+}/delete` | パスキーの id（本人のものだけ） | 確認の画面、`/mypage?done=passkey-deleted` | 削除成功後に会員情報変更通知 | 記録（パスキーの削除） | `reauth_intent` |
| `GET` `POST` `/account/delete` | なし | 確認の画面、`/?done=deleted` | 退会成功後、削除前の確認済みアドレスへ退会完了通知 | 退会失敗は `account.delete_failed` と `upstream_status`（応答本文は記録しない）。記録（退会。会員を消しても 1 年残す） | セッションを消す |
| `GET` `/help/recovery` | なし | 案内のページ（会員の情報は出さない） | なし | なし | なし |
| `GET` `/api/me` | なし | ログイン中の本人の情報（JSON）。未ログインは 401 | なし | なし | なし |
| `GET` `POST` `/api/auth/*` | Better Auth の API（下の表） | Better Auth の応答 | 新しい端末の通知（ログインのとき） | 記録（下の表）。5xx は共通の診断ログ | セッション・端末・登録の途中・Better Auth の state など |

### /api/auth で開いている API

表示名と画像を検査なしで変更できる `/api/auth/update-user` は `disabledPaths` で閉じています。画面から呼ぶ API（メールのコードの送信と確かめ、メールアドレスの変更、新規登録の完了）は、`disabledPaths` と `SERVER_ONLY` で閉じています（`src/infra/auth.ts`。e2e「画面から呼ぶ API は /api/auth から直接は呼べない」）。開いているものは次のとおりです。どれも Better Auth の回数制限（同じ IP は 1 分に 60 回）と、ほかのサイトからの呼び出しや戻り先を拒否する仕組み（`trustedOrigins`）が付きます。Better Auth を更新して API が増えると、`test/routes-doc.test.ts` が表の書き忘れを止めます。「使わない」は、このアプリの画面からは呼ばないものです。

| API | 受け取る値 | 返す値 | 送るメール | ログ | 置く Cookie | 守り |
| --- | --- | --- | --- | --- | --- | --- |
| `GET` `POST` `/api/auth/callback/:id` | LINE・Google からの code・state | 会員なら戻り先（`/mypage` など）。新しい人は会員を作らず `/?error=SIGNUP_REQUIRED`、失敗は `/?error=…` | 新しい端末の通知（会員で、初めての端末のとき）、ログイン方法の追加完了通知 | 会員なら記録（ログイン、LINE・Google の追加）。5xx は共通の診断ログ | セッション・端末（会員）、`signup`（新しい人）。state を消す | state を Cookie と照合する。新しい会員は作らない（`src/infra/social-signup.ts`） |
| `POST` `/api/auth/sign-in/social` | provider・戻り先（`callbackURL` など）・ID トークン | LINE・Google の認可の画面の URL（ID トークンなら会員のセッション。新しい人は登録の途中） | 新しい端末の通知（ID トークンで会員のとき） | ID トークンで会員なら記録（ログイン） | state、セッション・端末、`signup` | 戻り先は同じオリジンだけ（e2e「戻り先にほかのサイトを渡しても…」）。画面は `/login/:provider` から呼ぶ |
| `GET` `/api/auth/passkey/generate-authenticate-options` | なし | パスキーでのログインのチャレンジ | なし | なし | チャレンジの Cookie | 会員の情報を返さない |
| `POST` `/api/auth/passkey/verify-authentication` | パスキーの応答 | 会員のセッション（JSON） | 新しい端末の通知 | 記録（ログイン） | セッション・端末 | 署名を確かめる（Playwright の e2e「パスキーの登録・ログイン…」） |
| `GET` `/api/auth/passkey/generate-register-options` | なし | 登録のチャレンジ | なし | なし | チャレンジの Cookie | ログイン中だけ |
| `POST` `/api/auth/passkey/verify-registration` | パスキーの応答 | 登録する | 成功後に会員情報変更通知 | 記録（パスキーの追加） | なし | 本人確認（ログインから 10 分以内）が要る |
| `GET` `/api/auth/passkey/list-user-passkeys` | なし | 本人のパスキー | なし | なし | なし | 本人のものだけ |
| `POST` `/api/auth/passkey/update-passkey` | id・名前 | 名前を変える | なし | なし | なし | 本人のものだけ（使わない） |
| `POST` `/api/auth/passkey/delete-passkey` | id | 削除する | 成功後に会員情報変更通知 | 記録（パスキーの削除） | なし | 本人のものだけ。本人確認が要る（`hooks.before`）（画面は `/passkeys/:id/delete` から呼ぶ） |
| `GET` `POST` `/api/auth/get-session` | なし | 本人のセッションと会員の情報（JSON。以前の会員情報に残る LINE・Google の画像の URL（`image`）は返さない） | なし | なし | セッションの延長 | 本人だけ。`no-store`（使わない。画面はサーバーの中で呼ぶ） |
| `GET` `/api/auth/list-sessions` | なし | 本人のセッション | なし | なし | なし | ログインから 10 分以内だけ（使わない） |
| `GET` `/api/auth/list-accounts` | なし | 本人のログイン方法 | なし | なし | なし | 本人だけ（使わない） |
| `GET` `/api/auth/account-info` | accountId | 本人の LINE・Google のプロフィール | なし | なし | なし | 本人のアカウントだけ（使わない） |
| `POST` `/api/auth/get-access-token` | providerId | 本人の LINE・Google のトークン | なし | なし | なし | 本人のものだけ（使わない） |
| `POST` `/api/auth/refresh-token` | providerId | 本人の新しいトークン | なし | なし | なし | 本人のものだけ（使わない） |
| `POST` `/api/auth/sign-out` | なし | ログアウトする | なし | 記録（ログアウト） | セッションを消す | 本人だけ（画面は `/logout` から呼ぶ） |
| `POST` `/api/auth/revoke-session` | セッションのトークン | 消す | なし | なし | なし | 本人のものだけ（使わない） |
| `POST` `/api/auth/revoke-sessions` | なし | すべて消す | なし | なし | セッションを消す | 本人だけ（使わない） |
| `POST` `/api/auth/revoke-other-sessions` | なし | ほかのセッションを消す | なし | 記録（ほかの端末のログアウト） | なし | 本人だけ（画面は `/sessions/revoke-others` から呼ぶ） |
| `POST` `/api/auth/update-session` | 追加の項目 | 更新する | なし | なし | なし | 基本の項目は変えられない（使わない） |
| `POST` `/api/auth/link-social` | provider・戻り先 | LINE・Google の認可の画面の URL | なし | なし | state | 本人確認（10 分以内）が要る（`hooks.before`）。戻り先は同じオリジンだけ（画面は `/link/:provider` から呼ぶ） |
| `POST` `/api/auth/unlink-account` | providerId | ログイン方法を外す | 成功後に会員情報変更通知 | 記録（LINE・Google の解除） | なし | 本人確認が要る。直接呼ぶと最後のログイン方法も外せる（下の「残る危険」）（画面は `/unlink/:provider` から呼ぶ） |
| `POST` `/api/auth/delete-user` | なし | 本人を退会させる | 成功後、削除前の確認済みアドレスへ退会完了通知 | 記録（退会） | セッションを消す | 本人確認（10 分以内）が要る（画面は `/account/delete` から呼ぶ） |
| `GET` `/api/auth/delete-user/callback` | トークン | 断る | なし | なし（5xx は共通の診断ログ） | なし | 退会の確認メールを使わないので、トークンができない |
| `POST` `/api/auth/sign-up/email` | メールアドレス・パスワード・表示名 | 断る | なし | なし（5xx は共通の診断ログ） | なし | パスワードを有効にしていない。会員の作成も止める（e2e「パスワードの API は使えず…」） |
| `POST` `/api/auth/sign-in/email` | メールアドレス・パスワード | 断る | なし | なし（5xx は共通の診断ログ） | なし | パスワードを有効にしていない（e2e） |
| `POST` `/api/auth/request-password-reset` | メールアドレス | 断る | なし | なし（5xx は共通の診断ログ） | なし | パスワードの再設定のメールを設定していない（e2e） |
| `GET` `/api/auth/reset-password/:token` | トークン・戻り先 | 断る（403） | なし | なし | なし | 戻り先は同じオリジンだけ（e2e「戻り先にほかのサイトを渡しても…」）。トークンができない |
| `POST` `/api/auth/reset-password` | トークン・パスワード | 断る | なし | なし | なし | トークンができない |
| `POST` `/api/auth/change-password` | 今と新しいパスワード | 断る | なし | なし | なし | パスワードのログイン方法を作らない |
| `POST` `/api/auth/verify-password` | パスワード | 断る | なし | なし | なし | パスワードのログイン方法を作らない |
| `POST` `/api/auth/send-verification-email` | メールアドレス | 断る | なし | なし（5xx は共通の診断ログ） | なし | 確認のメールを設定していない（e2e） |
| `GET` `/api/auth/verify-email` | トークン | 断る | なし | なし | なし | 確認のメールを送らないので、トークンができない（トークンは秘密の値で署名） |
| `GET` `/api/auth/ok` | なし | `{ "ok": true }` | なし | なし | なし | 会員の情報を返さない |
| `GET` `/api/auth/error` | `?error` | Better Auth の誤りの画面 | なし | なし | なし | 会員の情報を出さない（使わない。誤りは `/` に回す） |

### 観点ごとの守りとテスト

| 観点 | 守っている仕組み | 確かめるテスト |
| --- | --- | --- |
| (1) 会員の有無が分かる応答 | メールアドレスでのログインは、会員の有無を問わず同じ応答で、同じく認証コードを送る。LINE などの新規登録で入力したアドレスが会員のものでも、同じ応答にし、コードの代わりにお知らせを送る（コードは作るが送らず、間違えた回数・期限の応答も同じ） | e2e「情報漏えいの確認: 会員のいるアドレス・いないアドレスで…」「LINE の新規登録で、ほかの会員のメールアドレスを入力しても…」 |
| (2) URL・ログ・画面・メールに出る個人情報と確認コード | 転送先は決まったパスだけ。ログには宛先とコードを出さない（コードを出す送信方法 `console` は `BASE_URL` が localhost のときだけ）。画面の宛先は伏せる。Cookie は暗号化。メールにリンクを入れない | e2e「情報漏えいの確認: 応答の転送先・ヘッダー・Set-Cookie と wrangler のログに…」「メールのコードで会員登録（端末A）」、単体 `test/mail.test.ts` |
| (3) Cookie の属性と中身 | `HttpOnly`・`SameSite=Lax`、https では `Secure`（端末と登録の途中は `__Host-` も）。アプリが置く Cookie の属性は 1 か所（`src/http/cookies.ts` の `cookieOptions`）で決める。画面をまたぐ値は暗号化（AES-GCM。Cookie の名前を結び付け、付け替えを防ぐ）、そのほかは乱数 | e2e「情報漏えいの確認: HTML と JSON の応答はすべて no-store、Cookie はすべて HttpOnly・SameSite」、単体 `test/cookies.test.ts`（https の `Secure`）・`test/seal.test.ts`・`test/signup.test.ts`・`test/session.test.ts`。Better Auth が置く Cookie（セッション・state・パスキーのチャレンジ）と、Better Auth の中で置く端末・LINE や Google の登録の途中の Cookie は、e2e が http で動くので `Secure` を確かめられない（`BASE_URL` が https のとき、`useSecureCookies` と `secure: config.secure` を渡している。`src/infra/auth.ts`・`src/infra/social-signup.ts`） |
| (4) 登録の途中の情報 | 32 バイトの乱数の Cookie で指し、D1 にはハッシュだけ。1 時間で無効。完了・取り消し・期限切れで消し（完了では、会員の情報を含まない受け付けた印だけを、Cookie が切れる 25 時間まで残す）、同じ Cookie では二度と完了できない。Cookie を持つブラウザだけが続けられる | e2e「メールのコードで会員登録（端末A）」「新規登録の途中: 無い・期限切れ・やめたとき…」 |
| (5) セッション | ログイン・登録の完了・本人確認で、Better Auth が新しいセッションを作る（前のセッションを引き継がない）。登録の途中の Cookie はセッションの代わりにならない。本人確認の続きは、会員とセッションに結び付けて暗号化する | e2e「メールのコードで会員登録（端末A）」「メールのコードで本人確認すると元の操作に戻り、古いセッションは消える」「本人確認の途中で別の会員としてログインすると…」 |
| (6) LINE・Google | state を Cookie と照合（Better Auth）。戻り先は固定のパス。Google は信頼済みに含めず、メールアドレスが確認済み同士のときだけ自動で結び付く。識別子は確かめたトークンから取り、フォームや URL からは受け取らない | e2e「LINE ログインの転送先」「Google ログインの転送先」「Google で始めた新規登録」、単体 `test/signup.test.ts` |
| (7) 確認コード | 6 桁・5 分・3 回まで（Better Auth。ハッシュで保存）。再送は間隔を延ばし、同じ宛先は 1 時間に 5 回、同じ IP は 30 回まで。ほかの会員のアドレスに作るコードは、本人の認証コードとは別の種類 | e2e「コードの再送」「LINE の新規登録で、ほかの会員の…」（4 回目で使えなくなる、本人の認証コードは使える） |
| (8) 回数制限の抜け道 | IP は Cloudflare が付ける `cf-connecting-ip` だけを使い、IPv6 は /64 をまとめて 1 つと数える（アドレスを変えてすり抜けられないように。Better Auth の制限と同じ）。送信は宛先ごと・IP ごと、ほかの会員のものかの確かめは IP ごと（1 時間に 30 回）、Better Auth の API は IP ごと | e2e「コードの再送」「ほかの会員が登録している電話番号は…」、単体 `test/throttle.test.ts`・`test/taken-check.test.ts` |
| (9) 他サイトからの送信・オープンリダイレクト | `hono/csrf` と Better Auth の `trustedOrigins`。本人確認の戻り先は決まったパスだけ（`src/http/session.ts`）。OAuth の戻り先は固定で、Better Auth の API に渡す戻り先も同じオリジンだけ | e2e「他サイトからのフォーム送信は 403」「情報漏えいの確認: 戻り先にほかのサイトを渡しても、そこへは転送しない」 |
| (10) キャッシュと `Referrer-Policy` | HTML と JSON に `no-store`。`Referrer-Policy: strict-origin-when-cross-origin`。URL に個人情報を入れない | e2e「情報漏えいの確認: HTML と JSON の応答はすべて no-store…」「ログイン画面とセキュリティヘッダー」 |
| (12) アイコンの画像 | 形式は拡張子ではなく中身で決め、JPEG・PNG・WebP・GIF だけを受け付ける（SVG は中にスクリプトを持てるので受け付けない）。10MB・縦横それぞれ 12,000 ピクセル・縦×横 1 億ピクセルまで。保存する前に必ず 512×512 の WebP に作り直し、EXIF（撮影場所など）と元の画像は残さない。配信は `image/webp` と `nosniff` で、キーは推測できない乱数（会員の ID を含まず、登録のたびに変える）。登録は同じ会員で 1 日 20 回まで（変換の費用を抑える）。変更・削除・退会で前の画像を消し（変換のあいだに退会したら、置いた画像も消す）、ブラウザーなどには使うたびに確かめ直させるので、消した画像は前の URL では見られない。Better Auth の `image` は応答から外す（`src/infra/schema.ts`） | 単体 `test/icon.test.ts`・`test/icon-screens.test.ts`、e2e「JavaScript なしでアイコンを登録すると…」「JavaScript があれば、丸い枠の中で…」「退会すると会員情報と関連データが消え…」 |
| (13) LINE・Google の画像の取り込み（ほかの場所への接続） | 新規登録のために認証から戻ったときに、LINE・Google の ID トークンの `picture` を取りに行く。https で、LINE は `profile.line-scdn.net`、Google は `lh3`〜`lh6.googleusercontent.com` だけ（ポートの指定・利用者名つきは受け付けない。`src/domain/icon.ts` の `iconSourceUrl`）。転送は追わず、3 秒・10MB で打ち切る（大きさを申告しない応答も読んだ分で数える）。取れた画像は自分で登録したときと同じ判定と作り直しを通し、登録中は本人の Cookie でだけ読める非公開の一時画像にする。登録完了時に別のキーで公開する。配信元 URL は保存も表示もしない。取り込めなくても登録は完了する。取り込みの失敗は URL を含めずにログに出す | 単体 `test/icon.test.ts`・`test/signup.test.ts`・`test/social-icon.test.ts` |
| (11) 同時に送ったときの二重登録 | `user` の `email`・`phoneNumber`、`account` の（`providerId`・`accountId`）の一意の制約。完了のときに確かめ直して、どれと重なったかを知らせる | e2e「新規登録の途中: …ほかの端末で先に済んだら会員を増やさない」「登録の完了の時点で、同じ LINE・Google のアカウントの会員がすでにあれば…」 |

### 残る危険

| 危険 | 抑えている仕組み | 受け入れる理由 |
| --- | --- | --- |
| 電話番号の重複の案内で、その番号が会員のものと分かる | 同じ IP から 1 時間に 30 回まで | 番号は確認コードで確かめない連絡先で、重複は受け付けないため、知らせないと入力し直せない（運営初期の割り切り。#89） |
| すでにいる会員が `/onboarding` でメールアドレスを登録するとき、ほかの会員のアドレスだとその場で知らせる | ログイン中の会員だけが使える。同じ IP から 1 時間に 30 回まで | 届くのは、メールアドレスの無い以前からの会員（以前に登録した LINE の会員など）だけ。新規登録は #93 で応答を同じにした |
| メールアドレスの変更で、ほかの会員のアドレスにはコードを送らないので、応答が速い | 本人確認（ログインから 10 分以内）が要り、宛先ごと・IP ごとの回数制限がある | Better Auth の作りによる差で、ログイン中の会員だけが試せる（`docs/production.md` の「運用メモ」） |
| 新規登録の完了の時点で、同じメールアドレスの会員がいると「すでに会員登録されています」と出す | コードで本人のアドレスと確かめたあとだけ | アドレスの持ち主にだけ分かることなので、漏えいにならない |
| 登録の途中の Cookie を持つブラウザを、ほかの人が 1 時間のうちに使うと、登録を続けられる | 期限 1 時間、「登録をやめる」で消える | 端末を直接触る前提で、前はセッション（60 日）がすぐにできていたので悪くなっていない |
| 本人確認（10 分ルール）のあいだに LINE・Google のログインで別の会員に入ると、続きの操作をしない | 続きは会員とセッションに結び付けて確かめる | 正しく止まる（e2e で確かめている） |
| 他人が、ある宛先へのコードの送信を 1 時間の上限（5 回）まで使い切ると、その人はメールでのログイン・本人確認ができなくなる（middle） | 再送の間隔を延ばす。Turnstile（設定したとき）は最初の送信にかかる | 宛先ごとの上限は、他人のアドレスへの大量の送信（費用と迷惑）を止めるために要る。直すなら、ログイン中の本人の操作の枠を分ける、宛先と IP の組で数える、再送にも Turnstile をかける |
| IPv6 の /64 を多く持つ人や、多くの IPv4 を使う人は、IP ごとの上限（重複の確かめ・送信）を超えて試せる（middle） | IPv6 は /64 で数える。送信は宛先ごとの上限もある | IP で数える限り避けられない。直すなら、`/signup` でメールアドレスを入力するときと `/email/change` に Turnstile をかけるか、Cloudflare の WAF で回数を制限する |
| 新規登録のお知らせのメールは、ふだんの通知と同じ送り方（打ち切りなし、SES の 429・5xx は 10 回まで送り直す）なので、SES や SMTP が不調なときは、確認コード（5 秒で打ち切り、送り直しは 2 回まで）と応答時間がずれ、会員のアドレスか分かりうる（low） | ふだんの状態では同じ応答で、宛先ごと・IP ごとの回数制限がある | 送り先のサービスが不調なときだけのずれ。直すなら、お知らせも確認コードと同じ送り方にする |
| `/api/auth/unlink-account` を直接呼ぶと、最後のログイン方法も外せる（low） | 本人確認（10 分以内）が要る | 本人の操作で本人が困るだけ（画面は `canRemove` で止める）。直すなら、`/unlink-account` を `disabledPaths` に入れる |
| アイコンの URL を知る人は、ログインしていなくても画像を見られる（low） | URL は推測できない乱数で、会員の ID を含まず、登録のたびに変わる | ほかの会員に見せるための画像で、本人が選んで登録する（docs/rules.md「ユーザーネームとアイコン」） |
| アイコンの変更・退会のときに、R2 の障害で前の画像を消し損ねると、前の URL を知る人はその画像を見られる（low） | 消し損ねたキーをログに出し、運営が手で消す（`docs/production.md`「不適切なアイコンを消すとき」の 2）。削除の画面は、画像を消せなければアイコンを外さない | 変更・退会は、会員の情報を先に変えないと、新しいアイコンや退会を止めることになる。直すなら、消し損ねたキーを D1 に残して、あとで消し直す |
| Google・LINE が画像の配信元を変えると、新規登録でアイコンを取り込めなくなる（low） | 取り込めなくても登録は完了し、アイコンはあとで登録できる | 配信元を広く許すと、ほかの場所へ取りに行かせる余地が増える。配信元は ID トークンの `picture` から確かめて足す |
| 確認コードをメールの件名に入れているので、ロック画面の通知などに出る（low） | コードは 5 分で無効、3 回まで | 入力しやすさのため（多くのサービスと同じ）。直すなら、件名からコードを外す |
| 確認コードを塩なしの SHA-256 で D1 に置いている（6 桁なので、D1 の写しがあれば戻せる）（low） | コードは 5 分で無効。D1 は Cloudflare の中だけ | D1 の写しを持つ人には、ほかの情報も見える。直すなら、Better Auth の `storeOTP` を `"encrypted"` にする |
| Google がメールアドレスを未確認と返すと、会員のアドレスなら「同じメールアドレスの会員情報がすでにあります」と出る（low・未確認） | Google のアカウント 1 つにつき 1 回しか試せない | Google が未確認と返すアカウントを作れるかは確かめていない。直すなら、汎用の文にする |
| 画面をまたいで覚える Cookie（`otp_email`・`change_email`・`onboard`・`reauth_intent`）に `__Host-` を付けていない（low） | 暗号化しているので、差し込まれても読めず、書き換えも通らない | 同じドメインの別のサブドメインを使っていない。直すなら、https では `__Host-` を付ける |

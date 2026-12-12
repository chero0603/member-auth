---
name: verify-member-auth
description: member-auth の変更を、実シークレットを使わない開発サーバー（npm run dev:isolated）で実際に動かして確かめ、コマンドと出力を証拠として残す。画面やログインの流れを変えたとき、PR を出す前に使う。
---

テストが通ることとは別に、変えた振る舞いを実際に動かして確かめる。ここで残したコマンドと出力を PR の Verification に貼る。下の流れのうち、変えた振る舞いに関わるものを選んで動かす（流れの土台を変えたときは全部）。

## Launch

`npm run dev:isolated` を、出力をファイルに書き出してバックグラウンドで起動する（Bash の `run_in_background`。例 `npm run dev:isolated > <一時ディレクトリ>/dev.log 2>&1`）。http://localhost:8790 で開く。`.dev.vars` は読まず、ダミーの設定で動く。メール・SMS は送られず、本文がこの出力に `[mail] to=…`・`[sms] to=…` の形で出る。

起動を待つ（60 秒たっても起動しなければ、出力の末尾を出して失敗で終わる。そのときは先へ進まず、出力を見て起動し直す）: `for i in $(seq 1 60); do curl -s -o /dev/null -m 2 http://localhost:8790/assets/app.css && break; sleep 1; done; curl -s -o /dev/null -m 2 http://localhost:8790/assets/app.css || { tail -n 20 <一時ディレクトリ>/dev.log; echo '!! 60 秒待っても起動しない（上の出力の末尾を見る）'; false; }`

## Doctor

- 出力に `Using secrets defined in .wrangler/isolated/isolated.env` があること（`.dev.vars` を読んでいないこと）
- `curl -s -o /dev/null -w '%{http_code}' http://localhost:8790/` が 200
- `Origin` を付けずにフォームを送ると 403（CSRF の保護）
- ポートが使われていると言われたら、`npm run dev:isolated -- --stop` で前のものを止めてから起動し直す
- LINE・Google はダミーの設定なので、転送先の URL までしか確かめられない

## Drive

フォームは curl で送る。端末ごとに Cookie のファイルを分け（`J1`・`J2`…）、`Origin` を付ける。ほかの画面のルートは `src/features/<機能>/` のファイルの `.get`・`.post` を見る（どの機能があるかは `src/app.ts`。login は、メールアドレスでのログインが `email.ts`、電話番号でのログインが `phone.ts` に分かれている）。

### 準備

リポジトリの直下で、サーバーが起動してから実行する。準備と流れは 1 つのファイル（例 `$T/run.sh`）に書いて `bash $T/run.sh` で実行する。Bash ツールは呼び出しをまたいで関数と変数（`snap` が控えた位置も）を残さないため、別々に実行すると `post: command not found` になる。流れの一部だけを動かすときも、準備と一緒に書く。

準備の関数と変数は、このスキルのディレクトリの `prep.sh` にある。読み込むと、次のものが使えるようになり、前に通したときの回数の記録も消える。

- 関数: `post`・`get`・`body`・`h1`（画面）、`snap`・`since`（ログの位置）、`retry`・`mailcode`・`smscode`・`newdevice_subject`（届いたコード・メール）、`sql`・`rewind`（D1）
- 変数: `J1`〜`J3`（端末ごとの Cookie のファイル）、`EMAIL`・`PHONE`・`E164`・`UNREG`（毎回変わる送り先）、`DB`（D1 のファイル）

次のときは、その場で止まる（`run.sh` の終了コードは 143。Cleanup で dev:isolated を止めたときの 143 とは別で、`!!` の行が出るかで見分ける）。`!!` の行に、理由と、止めた行（`run.sh` の何行目か）とその手順が出る。止まったら、後の手順を続けずに原因を直してやり直す。

- サーバーが応答しない（起動していない、起動の前に準備を実行した）。出力の末尾も出す
- D1 のファイルが 1 つに定まらない（無ければ、別の場所で dev:isolated を起動しているなど、このディレクトリの `.wrangler/isolated` に D1 が無い。2 つ以上なら古いデータが残っている）
- `retry` で待つもの（コード、通知メールの件名）が 8 秒待ってもログに出ない（再送の間隔より早く同じ宛先へ送り直した、送信に失敗した、など）。空のコードで送る前に止まる

```bash
B=http://localhost:8790; T=<一時ディレクトリ>; LOG=$T/dev.log
source .claude/skills/verify-member-auth/prep.sh
```

### 流れと、期待する応答

コメントの `→` の後ろが、期待する出力。続けて実行する前提で、手順 8・9 は手順 6 の本人確認から 10 分以内に行う（過ぎると `/reauth` へ回る）。

```bash
# 1. メールのコードでのログイン（新しい会員）
snap; post $J1 /login/email --data-urlencode "email=$EMAIL"              # → 302 http://localhost:8790/login/email/code
post $J1 /login/email/verify --data-urlencode "otp=$(mailcode $EMAIL)"   # → 302 http://localhost:8790/mypage
get $J1 /mypage                                                          # → 302 http://localhost:8790/onboarding
h1 $J1 /onboarding                                                       # → 会員情報の登録

# 2. 会員登録（お名前と電話番号。メールアドレスは 1 で確認済み）
post $J1 /onboarding --data-urlencode familyName=検証 --data-urlencode givenName=太郎 --data-urlencode phone=03-1234-5678  # → 400
snap; post $J1 /onboarding --data-urlencode familyName=検証 --data-urlencode givenName=太郎 --data-urlencode phone=$PHONE  # → 302 …/onboarding/verify
post $J1 /onboarding/verify --data-urlencode "smsOtp=$(smscode $E164)" --data-urlencode emailOtp=   # → 302 …/mypage?done=registered
body $J1 '/mypage?done=registered' | grep -c '会員登録が完了しました'      # → 1

# 3. 電話番号でのログイン: 以前ログインした端末は SMS のコードだけで入れる
post $J1 /logout                                                         # → 302 http://localhost:8790/
rewind; snap
post $J1 /login/phone --data-urlencode phone=$PHONE                      # → 302 …/login/phone/code
post $J1 /login/phone/verify --data-urlencode "otp=$(smscode $E164)"     # → 302 …/mypage

# 4. 電話番号でのログイン: 新しい端末は、登録済みのメールアドレスのコードも求める
rewind; snap
post $J2 /login/phone --data-urlencode phone=$PHONE                      # → 302 …/login/phone/code
post $J2 /login/phone/verify --data-urlencode "otp=$(smscode $E164)"     # → 302 …/login/email/code?from=phone
body $J2 '/login/email/code?from=phone' | grep -o '新しい端末からのログインのため'   # → 新しい端末からのログインのため
post $J2 /login/email/verify --data-urlencode "otp=$(mailcode $EMAIL)"   # → 302 …/mypage
retry newdevice_subject $EMAIL                                           # → subject=【会員サービス】新しい端末またはブラウザからログインがありました
# 以前の端末（J1）のマイページに出る警告
body $J1 /mypage | grep -o '新しい端末からのログイン' | head -1           # → 新しい端末からのログイン

# 5. 登録されていない番号には SMS を送らない（画面の応答は登録済みの番号と同じ）
snap; post $J3 /login/phone --data-urlencode phone=$UNREG                # → 302 …/login/phone/code
# 届かないことは待っても分からないので、e2e と同じく 1 秒待ってから数える
sleep 1; since | grep -c "\[sms\] to=+81${UNREG:1}"                      # → 0

# 6. 10 分ルール: ログインから 1 時間たったことにする → 本人確認 → 元の操作に戻る
USER_ID=$(sql 'SELECT "id" FROM "user" WHERE "email" = ?' "$EMAIL" | grep -oE '"id":"[^"]+"' | cut -d'"' -f4)
sql 'UPDATE "session" SET "createdAt" = ? WHERE "userId" = ?' "$(node -p 'new Date(Date.now() - 3600_000).toISOString()')" "$USER_ID"
get $J1 /profile                                                         # → 302 …/reauth
h1 $J1 /reauth                                                           # → 本人確認
rewind; snap
post $J1 /reauth/email                                                   # → 200
post $J1 /reauth/email/verify --data-urlencode "otp=$(mailcode $EMAIL)"  # → 302 …/reauth/done
get $J1 /reauth/done                                                     # → 302 …/profile
post $J1 /profile --data-urlencode familyName=検証 --data-urlencode givenName=花子   # → 302 …/mypage?done=profile

# 7. LINE・Google への転送先
post $J3 /login/line      # → 302 https://access.line.me/oauth2/v2.1/authorize?…
post $J3 /login/google    # → 302 https://accounts.google.com/o/oauth2/v2/auth?…

# 8. ほかの端末のログアウト（手順 6 から 10 分以内）
post $J1 /sessions/revoke-others                                         # → 302 …/mypage?done=revoked
get $J2 /mypage                                                          # → 302 http://localhost:8790/

# 9. 退会（手順 6 から 10 分以内）
h1 $J1 /account/delete                                                   # → 退会する
post $J1 /account/delete                                                 # → 302 …/?done=deleted
sql 'SELECT count(*) AS n FROM "user" WHERE "email" = ?' "$EMAIL"        # → [{"n":0}]

# 10. セキュリティヘッダー
curl -sI $B/ | grep -iE '^(content-security-policy|x-frame-options|x-content-type-options|referrer-policy):'
# → Content-Security-Policy: default-src 'none'; …／X-Frame-Options: DENY／X-Content-Type-Options: nosniff／Referrer-Policy: strict-origin-when-cross-origin
```

### 画面（Playwright）

見た目、ブラウザで動くスクリプト（`src/client/*.client.js`）、パスキーは Playwright（Chromium）で確かめる。台本はリポジトリの外（一時ディレクトリ）に置き、`import { chromium } from "<リポジトリ>/node_modules/playwright/index.mjs"` のように絶対パスで読み込む。パスキーは、`scripts/e2e.mjs` の「パスキーの登録・ログイン・本人確認・削除」と同じ仮想認証器（CDP の `WebAuthn.addVirtualAuthenticator`）を使う。コードは `$LOG` から、操作の前に控えた位置より後で探す。

確かめること（期待する結果）:

- `/` の見出しが「ログイン・会員登録」
- `/login/email/code` の再送ボタンが押せず、「あと30秒で再送できます」と出る（`resend.client.js`）
- 画面から会員登録（`#familyName`・`#givenName`・`#phone` → 「確認コードを送る」→ `#smsOtp`）→ `/mypage?done=registered`
- 「顔・指紋でログインできるようにする」→「この端末に保存する」→ `/mypage?done=passkey`。ログアウト →「顔・指紋でログイン」→ `/mypage`
- `console` のエラーと `pageerror`（CSP 違反を含む）が 0 件

`?done=registered` のマイページでは、完了の案内文にも「顔・指紋でログインできるようにする」が含まれる。`text=…` で押すと案内文に当たって進まないので、`a:has-text("顔・指紋でログインできるようにする")` のように要素を指定する。

画面写真は `page.screenshot({ path, fullPage: true })` で撮り、Read で開いて見る。

## Evidence

PR の Verification に、実行したコマンドと、応答（ステータスコード、転送先、画面の見出しなど）を貼る。確認コード・Cookie の値は貼らない。

## Cleanup

`npm run dev:isolated -- --stop` で止める（バックグラウンドの起動は終了コード 143 で終わる。止めたときの正常な終わり方）。データは `.wrangler/isolated` に残る。消すときはサーバーを止めてから `rm -rf .wrangler/isolated`。

## 手順を直すとき

ルートや応答を変えたときは、ここの手順と期待する応答も直す。

関数の定義は `prep.sh` に書き、この本文には位置引数（ドル記号のあとに数字が続くもの）を書かない。スキルを引数つきで呼ぶと、本文の位置引数が引数の語に置き換わって手順が壊れるため（`prep.sh` は置き換わらない）。

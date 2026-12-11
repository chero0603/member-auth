---
name: verify-member-auth
description: member-auth の変更を、実シークレットを使わない開発サーバー（npm run dev:isolated）で実際に動かして確かめ、コマンドと出力を証拠として残す。画面やログインの流れを変えたとき、PR を出す前に使う。
---

テストが通ることとは別に、変えた振る舞いを実際に動かして確かめる。ここで残したコマンドと出力を PR の Verification に貼る。下の流れのうち、変えた振る舞いに関わるものを選んで動かす（流れの土台を変えたときは全部）。

## Launch

サーバーの起動、確かめる流れ、停止を 1 つのスクリプトに書き、1 回の `bash` で実行する。スクリプトと Playwright の台本は `$TMPDIR/verify-member-auth/` に置く（サンドボックスの中で書ける一時ディレクトリ。実際のパスは `echo $TMPDIR` で確かめ、Write ツールにはそのパスを渡す）。全部を流すと数分かかるので、Bash ツールの時間制限を長め（例 600000 ミリ秒）にする。

- Claude Code のサンドボックスの中（Linux・WSL2）では、コマンドごとに `localhost` が分かれる。別の Bash の呼び出しで起動したサーバーには、`curl` もブラウザーも届かない（macOS は `.claude/settings.json` の `network.allowLocalBinding` で待ち受けを許している）
- Bash ツールは、呼び出しをまたいで関数と変数を残さない
- 流れの一部だけを動かすときも、起動・準備と一緒に書く

`npm run dev:isolated` は `.dev.vars` を読まず、ダミーの設定で http://localhost:8790 に起動する。メール・SMS は送られず、本文が出力に `[mail] to=…`・`[sms] to=…` の形で出る。スクリプトの最初に書く:

```bash
T=${TMPDIR:-/tmp}/verify-member-auth; mkdir -p $T; LOG=$T/dev.log; rm -f $T/jar*.txt
npm run dev:isolated > $LOG 2>&1 &
# スクリプトが終わるとき（途中で失敗しても）サーバーを止める
trap 'npm run dev:isolated -- --stop > /dev/null 2>&1' EXIT
for i in $(seq 1 60); do curl -s -o /dev/null -m 2 http://localhost:8790/assets/app.css && break; sleep 1; done
```

## Doctor

起動の直後に、同じスクリプトの中で確かめる。

- `grep -o 'Using secrets defined in [^ ]*' $LOG` が `.wrangler/isolated/isolated.env` を指す（`.dev.vars` を読んでいない）
- `curl -s -o /dev/null -w '%{http_code}' http://localhost:8790/` が 200
- `Origin` を付けずにフォームを送ると 403（CSRF の保護）
- ポートが使われていると出たら、前のものが残っている。`npm run dev:isolated -- --stop` で止めてから実行し直す
- LINE・Google はダミーの設定なので、転送先の URL までしか確かめられない

## Drive

フォームは curl で送る。端末ごとに Cookie のファイルを分け（`J1`・`J2`…）、`Origin` を付ける。ほかの画面のルートは `src/features/<機能>/` のファイルの `.get`・`.post` を見る（どの機能があるかは `src/app.ts`。login は、メールアドレスでのログインが `email.ts`、電話番号でのログインが `phone.ts` に分かれている）。

### 準備

Launch の続きに書く（リポジトリの直下で、サーバーが起動してから）。

```bash
B=http://localhost:8790
J1=$T/jar1.txt; J2=$T/jar2.txt; J3=$T/jar3.txt
# 本文が無くても POST にする（curl は --data が無いと GET を送り、/logout などが 404 になる）
post() { local j=$1 p=$2; shift 2; [ $# -eq 0 ] && set -- --data-raw ''; curl -s -o /dev/null -w '%{http_code} %{redirect_url}\n' -c $j -b $j -H "Origin: $B" "$@" "$B$p"; }
get() { curl -s -o /dev/null -w '%{http_code} %{redirect_url}\n' -c $1 -b $1 "$B$2"; }
body() { curl -s -c $1 -b $1 "$B$2"; }
h1() { body $1 "$2" | grep -oE '<h1[^>]*>[^<]*' | sed 's/<h1[^>]*>//' | head -1; }
# 送る操作の前に snap でログの位置を控え、そのあとに出たものだけを見る
snap() { M=$(wc -l < $LOG); }
since() { tail -n +$((M + 1)) $LOG; }
# 出力が空でなくなるまで、0.2 秒おきに最大 8 秒やり直す（ログへの書き出しは応答より遅れる。scripts/e2e.mjs の waitMail・waitSms と同じ）
retry() { local i out; for i in $(seq 1 40); do out=$("$@"); [ -n "$out" ] && { echo "$out"; return; }; sleep 0.2; done; echo "!! 8 秒待ってもログに出ない: $*" >&2; }
# 宛先に届いたコード（PR には貼らない）。メールは件名、SMS は [sms] to=… から [sms] end までの本文に入る。
# 送信が間隔の制限で止まると、画面の応答は同じでもコードは届かず、retry が「ログに出ない」と知らせる
mail_code() { since | grep -A1 -F "[mail] to=$1" | grep -F '[mail] subject=' | grep -oE '\b[0-9]{6}\b' | tail -1; }
sms_code() { since | sed -n "/\[sms\] to=$1\$/,/\[sms\] end/p" | grep -oE '\b[0-9]{6}\b' | tail -1; }
mailcode() { retry mail_code "$1"; }
smscode() { retry sms_code "$1"; }
# 宛先への、新しい端末の通知メールの件名
newdevice_subject() { since | grep -A1 -F "[mail] to=$1" | grep -o 'subject=.*新しい端末.*' | head -1; }
# .wrangler/isolated の D1 を読み書きする（時間の経過の再現。scripts/e2e.mjs が .wrangler/e2e に行うのと同じ）
DB=$(ls .wrangler/isolated/v3/d1/miniflare-D1DatabaseObject/*.sqlite 2>/dev/null | grep -v metadata)
[ "$(printf '%s' "$DB" | grep -c .)" -eq 1 ] || echo "!! D1 のファイルが 1 つではない（サーバーが起動していないか、古いデータが残っている）。rm -rf .wrangler/isolated してから実行し直す: $DB" >&2
sql() { node -e 'const { DatabaseSync } = require("node:sqlite"); const [f, q, ...a] = process.argv.slice(1); const s = new DatabaseSync(f).prepare(q); console.log(JSON.stringify(/^\s*select/i.test(q) ? s.all(...a) : s.run(...a)));' "$DB" "$@"; }
# 前に通したときの回数の記録を消す（同じ IP からの送信は 1 時間に 30 回までなので、何度も通すと上限にかかる）
sql 'DELETE FROM "throttle"' >/dev/null
# 再送の間隔を待ったことにする（同じ宛先へ 30 秒以内に送り直すと、コードは送られない）
rewind() { sql 'UPDATE "throttle" SET "lastAt" = "lastAt" - 600000' >/dev/null; }
STAMP=$(date +%s); EMAIL="verify-$STAMP@example.jp"
PHONE="090$(printf '%08d' $((STAMP % 100000000)))"; E164="+81${PHONE:1}"
UNREG="080$(printf '%08d' $(((STAMP + 7) % 100000000)))"
```

### 流れと、期待する応答

準備の続きに書く。コメントの `→` の後ろが、実行したときの出力。続けて実行する前提で、手順 8・9 は手順 6 の本人確認から 10 分以内に行う（過ぎると `/reauth` へ回る）。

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

見た目、ブラウザで動くスクリプト（`src/client/*.client.js`）、パスキーは Playwright（Chromium）で確かめる。

- 台本は `$T` に置き、`import { chromium } from "<リポジトリ>/node_modules/playwright/index.mjs"` のように絶対パスで読み込む
- 台本も Launch と同じスクリプトの中で `node $T/browser.mjs` として実行する（別の呼び出しからはサーバーに届かない）
- Chromium は `npm install`（`prepare`）で入っている。起動できなければ、人に `npm install` を頼む（サンドボックスの中では実行できない）
- パスキーは、`scripts/e2e.mjs` の「パスキーの登録・ログイン・本人確認・削除」と同じ仮想認証器（CDP の `WebAuthn.addVirtualAuthenticator`）を使う
- コードは `$LOG` から、操作の前に控えた位置より後で探す

確かめること（期待する結果）:

- `/` の見出しが「ログイン・会員登録」
- `/login/email/code` の再送ボタンが押せず、「あと30秒で再送できます」と出る（`resend.client.js`）
- 画面から会員登録（`#familyName`・`#givenName`・`#phone` → 「確認コードを送る」→ `#smsOtp`）→ `/mypage?done=registered`
- 「顔・指紋でログインできるようにする」→「この端末に保存する」→ `/mypage?done=passkey`。ログアウト →「顔・指紋でログイン」→ `/mypage`
- `console` のエラーと `pageerror`（CSP 違反を含む）が 0 件

`?done=registered` のマイページでは、完了の案内文にも「顔・指紋でログインできるようにする」が含まれる。`text=…` で押すと案内文に当たって進まないので、`a:has-text("顔・指紋でログインできるようにする")` のように要素を指定する。

画面写真は `page.screenshot({ path, fullPage: true })` で `$T` に撮り、Read で開いて見る。

## Evidence

PR の Verification に、実行したコマンドと、応答（ステータスコード、転送先、画面の見出しなど）を貼る。確認コード・Cookie の値は貼らない。

## Cleanup

サーバーは Launch の `trap` が、スクリプトの終わりに止める。データは `.wrangler/isolated` に残る。消すときは `rm -rf .wrangler/isolated`（サーバーが動いていないときに）。

## 手順を直すとき

ルートや応答を変えたときは、ここの手順と期待する応答も直す。

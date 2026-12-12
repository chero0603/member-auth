# verify-member-auth の準備（SKILL.md の「準備」から source する）。
# 呼ぶ前に B（開くアドレス）・T（一時ディレクトリ）・LOG（dev:isolated の出力のファイル）を決めておく。
# 関数は位置引数（$1 など）を使うので、SKILL.md の本文には書かない（スキルを引数つきで呼ぶと、本文の位置引数が
# 引数の語に置き換わり、関数が壊れるため）。
J1=$T/jar1.txt; J2=$T/jar2.txt; J3=$T/jar3.txt; rm -f $J1 $J2 $J3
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
[ "$(printf '%s' "$DB" | grep -c .)" -eq 1 ] || echo "!! D1 のファイルが 1 つではない（サーバーの起動前か、古いデータが残っている）。サーバーを止め、rm -rf .wrangler/isolated してから起動し直す: $DB" >&2
sql() { node -e 'const { DatabaseSync } = require("node:sqlite"); const [f, q, ...a] = process.argv.slice(1); const s = new DatabaseSync(f).prepare(q); console.log(JSON.stringify(/^\s*select/i.test(q) ? s.all(...a) : s.run(...a)));' "$DB" "$@"; }
# 前に通したときの回数の記録を消す（同じ IP からの送信は 1 時間に 30 回までなので、何度も通すと上限にかかる）
sql 'DELETE FROM "throttle"' >/dev/null
# 再送の間隔を待ったことにする（同じ宛先へ 30 秒以内に送り直すと、コードは送られない）
rewind() { sql 'UPDATE "throttle" SET "lastAt" = "lastAt" - 600000' >/dev/null; }
STAMP=$(date +%s); EMAIL="verify-$STAMP@example.jp"
PHONE="090$(printf '%08d' $((STAMP % 100000000)))"; E164="+81${PHONE:1}"
UNREG="080$(printf '%08d' $(((STAMP + 7) % 100000000)))"

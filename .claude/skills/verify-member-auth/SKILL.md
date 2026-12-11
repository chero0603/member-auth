---
name: verify-member-auth
description: member-auth の変更を、実シークレットを使わない開発サーバー（npm run dev:isolated）で実際に動かして確かめ、コマンドと出力を証拠として残す。画面やログインの流れを変えたとき、PR を出す前に使う。
---

テストが通ることとは別に、変えた振る舞いを実際に動かして確かめる。ここで残したコマンドと出力を PR の Verification に貼る。

## Launch

`npm run dev:isolated` をバックグラウンドで起動する（Bash の `run_in_background`）。http://localhost:8790 で開く。`.dev.vars` は読まず、ダミーの設定で動く。メール・SMS は送られず、本文がこのコマンドの出力に `[mail] to=…`・`[sms] to=…` の形で出る。

起動を待つ: `for i in $(seq 1 60); do curl -s -o /dev/null -m 2 http://localhost:8790/assets/app.css && break; sleep 1; done`

## Doctor

- 出力に `Using secrets defined in .wrangler/isolated/isolated.env` があること（`.dev.vars` を読んでいないこと）
- `curl -s -o /dev/null -w '%{http_code}' http://localhost:8790/` が 200
- ポートが使われていると言われたら、`npm run dev:isolated -- --stop` で前のものを止めてから起動し直す
- LINE・Google はダミーの設定なので、転送先の URL までしか確かめられない

## Drive

フォームは curl で送る。Cookie を保存し、`Origin` を付ける（付けないと CSRF の保護で 403 になる。これ自体も確かめられる）。

メールのコードでのログイン（確かめた手順）:

```bash
B=http://localhost:8790; J=<一時ディレクトリ>/jar.txt; LOG=<dev:isolated の出力ファイル>
EMAIL="verify-$(date +%s)@example.jp"
curl -s -o /dev/null -w '%{http_code} %{redirect_url}\n' -c $J -b $J -H "Origin: $B" --data-urlencode "email=$EMAIL" $B/login/email
# → 302 http://localhost:8790/login/email/code
CODE=$(grep -A6 "\[mail\] to=$EMAIL" $LOG | grep -oE '\b[0-9]{6}\b' | head -1)
curl -s -o /dev/null -w '%{http_code} %{redirect_url}\n' -c $J -b $J -H "Origin: $B" --data-urlencode "otp=$CODE" $B/login/email/verify
# → 302 http://localhost:8790/mypage（新しい会員は /mypage から /onboarding へ）
```

ほかの画面のルートは `src/features/<機能>/` のファイルの `.get`・`.post` を見る（どの機能があるかは `src/app.ts`。login は、メールアドレスでのログインが `email.ts`、電話番号でのログインが `phone.ts` に分かれている）。10 分ルールなど時間の経過が要る振る舞いは、`scripts/e2e.mjs` が `node:sqlite` で `.wrangler/e2e` の D1 を書き換えて再現している。同じことを `.wrangler/isolated` に対して行う。

画面の見た目やパスキーは、Playwright（`scripts/e2e.mjs` の使い方を参照）で開いて確かめる。

## Evidence

PR の Verification に、実行したコマンドと、応答（ステータスコード、転送先、画面の見出しなど）を貼る。確認コード・Cookie の値は貼らない。

## Cleanup

`npm run dev:isolated -- --stop` で止める。データは `.wrangler/isolated` に残る。消すときはサーバーを止めてから `rm -rf .wrangler/isolated`。

## 状態

下書き。メールのコードでのログインは 2026-12-11 に上の手順で確かめた。ほかの流れは #8 で通しで実行して書き足す。

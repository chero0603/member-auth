# 認証から独立した公開案内

案内は [Workers Static Assets](https://developers.cloudflare.com/workers/static-assets/) だけで配信します。管理者が認証と別の名前の Worker（`member-public-guide`）に専用の HTTPS ホストを割り当てます。認証のルートと重ならないことを確認します。認証 Worker、D1、R2、秘密、外部スクリプト、フォームは使いません。認証 Cookie の Domain や CSP の許可先も広げません。

## 原稿の確認と反映

1. `guide/example.json` は検証専用です。`node scripts/build-guide.mjs --preview` で仮ドメインの設定例が表示され、注意書き付きの見本が `.wrangler/guide/dist/` にできます。ここは公開しません。
2. 運営が同じ形式で利用規約、プライバシーポリシー、よくある質問、お問い合わせ、障害・メンテナンス情報の原稿を用意します。本文はプレーンテキストで、改行を保ちます。問い合わせ先には公開できる連絡方法を記載します。障害情報には更新日時、影響、次回更新予定を記載し、日時にはタイムゾーンを添えます。会員情報や秘密を含めません。
3. 運営が全項目を承認した版だけ `approved` を `true` にします。見本ファイルを編集せず、承認版は別のファイルに保存します。リポジトリ直下で原稿のパス、認証の `BASE_URL`、案内の URL をこの順に指定します。下記の変数には管理者が決めた値を入れます。

   ```sh
   node scripts/build-guide.mjs --check "$MANUSCRIPT" "$BASE_URL" "$GUIDE_ORIGIN"
   ```

   検査だけを行い、ファイル生成や外部通信はしません。必須項目の欠落・空欄、未承認、見本と同じ値の残存を検出します。両 URL には別々の HTTPS ホスト名を指定します（英数字とハイフンのラベル、末尾の `/` は任意）。仮ドメイン、IP、資格情報、ポート、パス、クエリ、フラグメントは使えません。承認の事実、本文の妥当性、時刻の正確さ、ホストの所有・疎通は管理者が確認します。

   表示された 5 URL を照合し、同じ入力で次を実行します。

   ```sh
   node scripts/build-guide.mjs "$MANUSCRIPT" "$BASE_URL" "$GUIDE_ORIGIN"
   ```

   生成に失敗した場合、以前の出力は使いません。生成先（`guide/` 内の dist）に案内の HTML、`assets/app.css`、[`_headers`](https://developers.cloudflare.com/workers/static-assets/headers/) 以外のファイルがなく、内容が承認版と一致することを確認します。
4. 管理者が `guide/wrangler.jsonc` を指定して案内だけをデプロイします。認証用の `npm run deploy` には含まれません。更新時も案内だけを反映し、誤りがあれば直前の承認版から再生成して戻します。障害が復旧したら影響と次回更新予定も更新します。

## リンクと独立性の確認

[認証側の手順 2](production.md) では、公開用の生成結果から最初の 3 項目だけを設定します。以下は検証用です。正式なホストが決まるまで本番設定には転記しません。会員識別子やクエリは付けません。

| 認証側の設定 | 公開 URL の例 | 表示場所 |
| --- | --- | --- |
| `TERMS_URL` | `https://guide.example.com/terms` | ログイン・会員登録 |
| `PRIVACY_URL` | `https://guide.example.com/privacy` | ログイン・会員登録 |
| `SUPPORT_URL` | `https://guide.example.com/support` | メールアドレスが使えなくなった方への案内など |

出力の `faq` と `status` は直接アクセス用です。仮の例は `https://guide.example.com/faq` と `https://guide.example.com/status` です。案内各ページから `/faq` と `/status` に移れます。`/` にも障害情報を表示します。認証停止中に使えるよう、平常時から `/status` の直接の URL を周知します。DNS や Cloudflare 自体の共通障害では両方とも見られない場合があります。

管理者が検証環境で 3 リンクを開き、検証用の認証 Worker だけを停止してから、別のブラウザで 5 URL を直接開きます。ログイン不要で HTTP 200 になり、案内宛てのリクエストに認証 Cookie、Authorization、確認コードなどがなく、認証側への通信もないことを開発者ツールで確認します。検証後は認証を戻します。秘密や通信内容を転記せず、確認日時と成否を記録します。

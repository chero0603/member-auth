# 確認コードの異常の通知

確認コードの送信と照合の結果を、要求ごと・処理ごとに 1 点だけ Workers Analytics Engine のデータセット `member_auth_code_metrics` に書きます（`src/infra/security-metrics.ts`。#267）。成功も数えるので、件数と率の両方を出せます。宛先・IP アドレス・会員 ID・コードは書きません。書けなくても画面の結果は変わらず、ログに `metrics.write_failed` が出ます。

| 列 | 値 |
| --- | --- |
| `index1`・`blob1` | `code.send`（送信）か `code.verify`（照合） |
| `blob2` | 送信は `sent`・`recent`（再送待ち）・`limited`（上限）・`failed`（送信の障害）。照合は `success`・`mismatch`・`expired`・`limited`（間違えすぎ）・`failed`（処理の障害）・`unknown` |
| `blob3`・`double1` | `BASE_URL` のホスト名（環境の区別）と、件数 1 |
| `blob4` | 誰のコードか。`admin`（`/admin/login`）・`staff`（`/staff/login`）・`member`（そのほかの会員の画面） |

管理者のログインのコードだけを、直近 1 日について結果ごとに数える例（Analytics Engine の SQL API。Monitors の条件にも同じ `blob4 = 'admin'` を使えます）:

```sql
SELECT blob2 AS outcome, SUM(_sample_interval) AS n
FROM member_auth_code_metrics
WHERE blob1 = 'code.verify' AND blob3 = '<本番のホスト名>' AND blob4 = 'admin'
  AND timestamp > NOW() - INTERVAL '1' DAY
GROUP BY outcome
```

通知は Cloudflare の [Monitors](https://developers.cloudflare.com/notifications/monitors/)（**Alerts** → **Monitors**）で、データセット `events.analyticsEngine.member_auth_code_metrics` を評価して出します。Cloudflare が送るので、確認コードと同じ SMTP の障害でも届きます。宛先は XServer 以外の管理者のアドレスにします。この SQL API の `COUNT` には標本の重みが自動でかかります（Analytics Engine 専用の SQL API で数えるときは `SUM(_sample_interval)` を使います）。Free プランの目安は書き込み 1 日 10 万点、読み取り 1 日 1 万回で、現時点では課金されません（[料金](https://developers.cloudflare.com/analytics/analytics-engine/pricing/)）。Monitors は、このアカウントでプランを変えずに作成できることを、人がダッシュボードで確かめました（2026-12-18。#267）。

公開前に人が作る Monitors（数値は初期値。公開後 2 週間の実績で見直し、変えた値と理由をここに書きます）:

| 目的 | 方式と条件 |
| --- | --- |
| 送信の障害 | SLO。悪い件数は `blob2 = 'failed'`、全体は `blob1 = 'code.send'`。目標 95%、最小件数 5 |
| 照合の処理の障害 | しきい値。`blob1 = 'code.verify' AND blob2 = 'failed'` が 15 分で 1 件以上 |
| 総当たり・大量送信の兆候 | 異常検知（増加）。`blob2 IN ('mismatch', 'limited')` の件数。最小件数 20 |
| 計測の停止 | しきい値。`blob1 = 'code.send'` が 24 時間で 0 件（利用が無い日も知らせる）。Workers Logs の `metrics.write_failed` も見る |

どれも `WHERE accountTag = '<アカウント ID>' AND blob3 = '<本番のホスト名>'` を付けます。同じ異常の通知が続かないよう、再通知の間隔は 6 時間にします。復旧の知らせが届くかは試験で確かめ、届かなければダッシュボードで状態を見ます。試験は検証用の Worker で、違うコードを続けて入れる・送信を失敗させるなどして異常を起こし、通知が届くこと、止めたあとに戻ること、Monitors の件数が入れた回数と合うこと（標本補正）を確かめ、結果を Issue に残します。

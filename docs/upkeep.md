# 開発の仕組みの手入れ

開発の仕組みの振り返りと、週 1 回の定期の起動です。Issue からマージまでの流れ（`docs/dev-process.md`）には必須ではないので、書き出しの中核には入れず、プリセット `upkeep` に分けています（2026-12-14 に決定、#178）。

## 重要な判定の変異計測

PR の `decisions` は通常の ci と並行し、計測は最長2分です。両ジョブの必須工程が成功したことをマージ時と main の audit で照合します。週次と手動の `mutation` はテストを逆順にして同じ対象を毎回測り、準備込み8分で打ち切ります。前回の成功や差分には依存しません。

`node scripts/measure-decisions.mjs` は作業中のファイルを一時コピーし、`src/domain/`・`src/usecases/` の全 TypeScript ファイルと `kit/gate.ts` に変異を当てます。各ファイルと同名の単体テストを共有します（例外と追加の組合せは `scripts/decision-runner.mjs`）。`DECISION_REVERSE=1` で各テストファイル内の実行順を逆にできます。

| 変異を当てない境界 | 別に確かめること |
| --- | --- |
| 認証経路・Cookie | `auth.test.ts`・`http.test.ts`・`cookies.test.ts` と e2e で拒否、再認証、端末間の状態を確認 |
| D1・登録完了 | `db.test.ts`・`signup-race.test.ts` で保存結果、競合、重複登録の拒否を確認 |
| 外部送信・画面 | `smtp.test.ts`・`ses.test.ts`、入力欄のサーバーと画面の比較、e2e で確認 |
| Git・CI 操作 | `agent-merge.test.ts`・`deploy-check.test.ts` で検査の欠落や失敗時の停止を確認 |

これらの境界の変異を検出できるかは、この計測からは分かりません。

## 周辺を含む手元の追加調査

変異テストはコミット後に一時コピーで実行します。`node kit/analyze-mutation.mjs` は origin/main との分岐点からの変更行、`--recent` は過去 8 日分（履歴が短い場合は最初のコミットからの差分）、`--since <SHA>` はそのコミットから後（履歴に無ければ 8 日分）、`--all` は全対象です。全対象の一括計測は数時間かかるため通常の確認には使いません。

未記録の生き残りや時間切れは失敗です。ログで対象範囲を確認し、完了表示がなければ再計測します。生き残りにはテストを追加し、振る舞いが変わらない場合だけ `kit.mutants.json` に理由を記録します。全体を調べて未記録の生き残りを Issue に起票するときだけ `node kit/metrics.mjs --mutation` を手動実行します。

## 検査の復旧

`main` の検査の失敗の直し方（見つけるのは `/issue-run` の手順 1 と `kit/attention.mjs`。週次の変異テストは `kit/mutation-watch.mjs` が、`main` での最新の実行の失敗・取り消し・時間切れと、成功または定期起動の間隔が8日を超えたことを見る。直近20件が手動なら定期起動を別に調べる。#226）:

- ci ジョブ: ログで原因を確かめ、直す PR をマージする。一時的な失敗（ネットワーク、外部の障害）なら `gh run rerun <run の番号> --failed` で流し直す
- audit ジョブ: 出力の理由で、どのマージのどの記録が欠けたかを確かめる。その PR の差分を `/pr-merge` の審査で見直し、結果を Issue に残す（直す変更は PR にする）。照合の誤りなら kit を直す PR にする。audit は push ごとの新しいコミットだけを照合するので、次のマージで `main` の ci は成功に戻る
- 変異テスト: 生き残りは上のとおり直し、その PR をマージしたら流し直す。時間切れ・取り消し・起動の失敗も `gh workflow run mutation --ref main` で流し直す。定期起動が止まっているときは Actions のスケジュールも確認する。手動の成功だけでは定期起動の復旧を確認できない。

## 振り返り

開発の仕組みの振り返り（`/process-review`）では、AI エージェントが直近 30 日の数字（`node kit/metrics.mjs`。マージまでの時間、2 回目の審査の割合、文書の文字数、検査の所要時間、`main` の CI の工程ごとの所要時間（通常の検査の目標は 2 分。超えたら長い工程を添える）など。毎回計算し、保存しない）と、繰り返した審査の指摘から、規則を構造に移すか文書から消す案を最大 3 件出し、人が選んだものだけを起票します（上の見逃しの Issue だけは、人に聞かずに作る）。結果の要約は、リポジトリではなく Project の状態更新に、`## 振り返り` で始まる本文で残します（#126）。振り返りは、前回から 30 日たっていれば（`node kit/project.mjs --review-due` が 0）、人がふだん使う `/issue-run` と、Claude Code の `/issue-loop` の最後に、AI エージェントが自動で行います（このプリセットを書き出していないプロジェクトでは行わない）。そのときは人がそばにいて案を選べるので、新しい定期の起動は作りません（2026-12-13 に決定、#139）。`/issue-loop` では作業者は行わず、起動役が最後のまとめの後に 1 回だけ行います。人が `/process-review` を打っても始まります。

## 週 1 回の定期の起動

人が起動しなくても Claude Code が始めてよいのは、依存の更新（Dependabot の PR）と `main` の CI の赤（2026-12-13 に決定、#122）、週次の変異テストの起票（#226）だけです。毎週月曜の 9:00（Dependabot が PR を作る 6:00 の後）に、どの方法でも `node kit/weekly.mjs` を動かします。

- `node kit/attention.mjs` が、開いている Dependabot の PR と `main` の CI の最新、週次の変異テスト（`kit/mutation-watch.ts`）を調べ、どれかがあれば 0、どれも無ければ 1、調べられなければ（`gh` が失敗した）2 で終わります。`kit/weekly.mjs` は 0 のときだけ Claude Code を起動するので、何も無い週は起動しません。
- `kit/weekly.mjs` は、`origin/main` から一時の場所に新しい worktree を作って準備し（`/pr-merge` がブランチを切り替えるので、人の作業ツリーに触れないため）、`claude -p --permission-mode auto` に決まった指示の文（正本は `kit/weekly.ts`）を渡して、終わったら worktree を消します。Claude Code の出力は画面に出さず、git の共通のディレクトリ（`git rev-parse --git-common-dir`）の `kit-weekly/` に実行ごとのファイルで残し、終了コードとその場所だけを出します（出力は PR の本文を引用しうるので、weekly.mjs を動かした側に渡さないため）。`main` の CI の赤と週次の変異テストの理由は `/issue-run` の手順 1 のとおりに起票し、CI が赤ならそこで終え、そうでなければ Dependabot の PR を 1 つずつ `/pr-merge` の手順で審査・マージします。人の承認が要る PR は、今までどおり PR コメントを残して止め、次の PR に進みます。見ている人がいないので、人には質問しません。
- 許可の確認には、auto mode の判定で答えます。Dependabot の PR の本文やリリースノートは外の人が書いたものなので、すべてを許した Claude Code には読ませません（2026-12-13 の人の決定）。

登録はリポジトリの外の設定なので、作り直せるようにコマンドをここに書きます。どれも元の作業ツリーで実行します。定期の起動はログインのシェルの環境を読まないので、次の 2 つを登録に含めます。

- `node`: nvm を使う PC では `NODE_VERSION=default "$HOME/.nvm/nvm-exec" node …` で呼びます（nvm の既定の版を使うので、Node の版を変えても登録を直さなくてよい。`. "$HOME/.nvm/nvm.sh"` は dash の `sh` では読み込めない）。nvm を使わない PC では `node …` だけにして、`node` のディレクトリを PATH に足します。
- `gh` のアカウント: `.claude/settings.local.json` に `env.GH_CONFIG_DIR` があれば、同じ値を `GH_CONFIG_DIR` に入れます（無ければ付けない）。このリポジトリを読めないアカウントでは、`kit/attention.mjs` が 2 で終わり、Claude Code は起動しません。

Orca があれば、Orca の automation にします。precheck（`kit/attention.mjs`。PR の本文は読まない）は、予定の時刻の実行の前に、元の作業ツリーの今のブランチで動きます（`orca automations run` での実行では動かない）。0 なら、Orca が新しい worktree を作って repo の準備（Orca のリポジトリの設定の Setup。`node kit/worktree-setup.mjs` にしておく）を行い、Claude Code に `node kit/weekly.mjs` を動かすことだけを指示します。Orca の Claude Code は、Orca の設定の Claude の既定の引数で動きます（この PC ではすべてを許す。`--extra-agent-args` では許可の動かし方を変えられない）。そのため PR は読ませず、PR を読む審査とマージは、`kit/weekly.mjs` が起動する auto mode の Claude Code が行います（その出力も、ログのファイルの場所しか受け取らない）。Orca は、実行ごとの worktree と Claude Code の会話を、終わっても残します（消すのは Orca の画面か、`orca terminal close --worktree path:<場所> --all` のあとの `orca worktree rm --worktree path:<場所> --delete-branch`）。

```sh
orca automations create --name "依存の更新と main の CI" --trigger weekly --day 1 --time 09:00 --timezone Asia/Tokyo \
  --provider claude --repo path:"$PWD" --setup run \
  --precheck "GH_CONFIG_DIR='<上の値>' NODE_VERSION=default \"\$HOME/.nvm/nvm-exec\" node kit/attention.mjs" \
  --prompt "node kit/weekly.mjs を実行し、終わったら終了コードと出力をそのまま伝える。審査とマージで数十分かかることがあるので、時間切れの無い形（Bash の run_in_background）で実行して、終わるのを待つ。出力に出るログのファイルは開かず、ほかのことはしない。"
orca automations list               # 確かめる。消すときは orca automations remove --id <id>
orca automations runs --id <id>     # 実行の履歴。何も無い週は skipped_precheck
```

Orca が無ければ、OS の定期実行にします。

```sh
# 登録の名前は、元の作業ツリーのディレクトリの名前（下の <名前>）を付けて <名前>-weekly にする
NAME=$(basename "$PWD")

# Linux（cron）: 出た行を crontab -e で足す（消すときはその行を消す）
echo "0 9 * * 1 cd '$PWD' && PATH='$(dirname "$(command -v claude)"):$(dirname "$(command -v gh)"):/usr/bin:/bin' GH_CONFIG_DIR='<上の値>' NODE_VERSION=default \"\$HOME/.nvm/nvm-exec\" node kit/weekly.mjs >> \"\$HOME/$NAME-weekly.log\" 2>&1"

# Mac（launchd）: GH_CONFIG_DIR が要らなければ、その key と string を消す。消すときは
# launchctl bootout gui/$(id -u)/<名前>-weekly のあと、plist のファイルを消す
cat > ~/Library/LaunchAgents/$NAME-weekly.plist <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>$NAME-weekly</string>
  <key>WorkingDirectory</key><string>$PWD</string>
  <key>ProgramArguments</key><array><string>/bin/sh</string><string>-c</string>
    <string>NODE_VERSION=default "$HOME/.nvm/nvm-exec" node kit/weekly.mjs</string></array>
  <key>EnvironmentVariables</key><dict>
    <key>PATH</key><string>$(dirname "$(command -v claude)"):$(dirname "$(command -v gh)"):/usr/bin:/bin</string>
    <key>GH_CONFIG_DIR</key><string>上の値</string></dict>
  <key>StartCalendarInterval</key><dict><key>Weekday</key><integer>1</integer><key>Hour</key><integer>9</integer><key>Minute</key><integer>0</integer></dict>
  <key>StandardOutPath</key><string>$HOME/$NAME-weekly.log</string>
  <key>StandardErrorPath</key><string>$HOME/$NAME-weekly.log</string>
</dict></plist>
PLIST
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/$NAME-weekly.plist
```

```powershell
# Windows（タスク スケジューラ。PowerShell）: 消すときは Unregister-ScheduledTask -TaskName "<名前>-weekly"
$name = Split-Path -Leaf (Get-Location)
$action = New-ScheduledTaskAction -Execute "cmd.exe" -WorkingDirectory (Get-Location).Path `
  -Argument "/c node kit\weekly.mjs >> `"%USERPROFILE%\$name-weekly.log`" 2>&1"
$trigger = New-ScheduledTaskTrigger -Weekly -DaysOfWeek Monday -At 9am
Register-ScheduledTask -TaskName "$name-weekly" -Action $action -Trigger $trigger
```

Windows のタスク スケジューラは、ユーザーの環境変数（PATH など）で動きます（nvm-windows も、PATH に入る場所は版を変えても同じ）。`GH_CONFIG_DIR` が要るときは、ユーザーの環境変数に入れます。

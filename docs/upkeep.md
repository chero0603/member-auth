# 開発の仕組みの手入れ

開発の仕組みの振り返りと、週 1 回の定期の起動です。Issue からマージまでの流れ（`docs/dev-process.md`）には必須ではないので、書き出しの中核には入れず、プリセット `upkeep` に分けています（2026-12-14 に決定、#178）。

テストが見逃す変更が全体でどれだけあるか（`kit.config.json` の `mutation` の対象の全体で生き残った変異のうち、`kit.mutants.json` に残す理由を記録していないものの数）は、`node kit/metrics.mjs --mutation` で数えます（コードが変わって、もう当たらない記録も知らせる）。1 件でもあれば、このコマンドが、場所の一覧を入れた Issue を人に聞かずに作り、Backlog に置きます（同じ題名の開いている Issue があれば、コメントで足す）。着手するかは人が決めます（忘れないため。2026-12-14 に決定、#205）。ふだんは、PR ごとに変えた行だけに変異を当てれば足ります。全体は 1 時間以上かかることがあり、そのあいだは作業ツリーを使えないので、振り返りのうち、前に数えてから 90 日以上たったものだけで数えます。人が指示しなくても、`node kit/project.mjs --review-due` が振り返りの記録から時期を決めます（記録が見つからなければ数えるので、忘れる側には倒れない）（2026-12-14 に決定、#194）。

## 振り返り

開発の仕組みの振り返り（`/process-review`）では、Claude Code が直近 30 日の数字（`node kit/metrics.mjs`。マージまでの時間、2 回目の審査の割合、文書の文字数、検査の所要時間など。毎回計算し、保存しない）と、繰り返した審査の指摘から、規則を構造に移すか文書から消す案を最大 3 件出し、人が選んだものだけを起票します（上の見逃しの Issue だけは、人に聞かずに作る）。結果の要約は、リポジトリではなく Project の状態更新に、`## 振り返り` で始まる本文で残します（#126）。振り返りは、前回から 30 日たっていれば（`node kit/project.mjs --review-due` が 0）、人がふだん使う `/issue-run` と `/issue-loop` の最後に Claude Code が自動で行います（このプリセットを書き出していないプロジェクトでは行わない）。そのときは人がそばにいて案を選べるので、新しい定期の起動は作りません（2026-12-13 に決定、#139）。`/issue-loop` では作業者は行わず、起動役が最後のまとめの後に 1 回だけ行います。人が `/process-review` を打っても始まります。

## 週 1 回の定期の起動

人が起動しなくても Claude Code が始めてよいのは、依存の更新（Dependabot の PR）と `main` の CI の赤だけです（2026-12-13 に決定、#122）。毎週月曜の 9:00（Dependabot が PR を作る 6:00 の後）に、どの方法でも `node kit/weekly.mjs` を動かします。

- `node kit/attention.mjs` が、開いている Dependabot の PR と `main` の CI の最新を調べ、どちらかがあれば 0、どちらも無ければ 1、調べられなければ（`gh` が失敗した）2 で終わります。`kit/weekly.mjs` は 0 のときだけ Claude Code を起動するので、何も無い週は起動しません。
- `kit/weekly.mjs` は、`origin/main` から一時の場所に新しい worktree を作って準備し（`/pr-merge` がブランチを切り替えるので、人の作業ツリーに触れないため）、`claude -p --permission-mode auto` に決まった指示の文（正本は `kit/weekly.ts`）を渡して、終わったら worktree を消します。Claude Code の出力は画面に出さず、git の共通のディレクトリ（`git rev-parse --git-common-dir`）の `kit-weekly/` に実行ごとのファイルで残し、終了コードとその場所だけを出します（出力は PR の本文を引用しうるので、weekly.mjs を動かした側に渡さないため）。`main` の CI が赤なら `/issue-run` の手順 1 のとおりに起票して終え、そうでなければ Dependabot の PR を 1 つずつ `/pr-merge` の手順で審査・マージします。人の承認が要る PR は、今までどおり PR コメントを残して止め、次の PR に進みます。見ている人がいないので、人には質問しません。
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

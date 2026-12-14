# 開発の流れと守り

人と Claude Code の分担、`main` と秘密の値の守りとその限界、Issue の優先度、ほかのプロジェクトへの書き出し方です。この文書はほかのプロジェクトへも写すので、このリポジトリに固有の値は `kit.config.json` に、固有の守り（秘密の値の置き場所、本番の操作）は `CLAUDE.md` から辿れる文書に書きます。

## 開発の進め方

人は要件を決め、Claude Code が実装・品質・セキュリティを担います（2026-12-12 に決定、#80）。Claude Code の公式ベストプラクティスを大筋とし、pstack の考え方（実際に動かして確かめる、書いた者が判定しない、規則は文章より構造に入れる）を借りています。

| | 人 | Claude Code |
| --- | --- | --- |
| 要件 | やりたいことを伝え、Issue の完了条件・範囲外と、判断の要る点を決めて承認する | 今の振る舞いを調べ、完了条件ごとに確かめるテストを決めた Issue を書く |
| 実装と品質 | — | テストを先に書いて実装し、PR を出し、審査を通してマージする |
| 見つけた問題 | Backlog の Issue の Priority を見直し、着手するものを Todo にする | critical・high を起票して Backlog に置く |
| 本番と守り | デプロイ、実際の秘密の値、依存の追加（依存のファイル（`kit.config.json` の `dependencyFiles`）の編集）の承認 | ガードの設定の変更（PR の審査で見る） |

作業は GitHub の Issue と Project（`kit.config.json` の `project`）で管理します。Status は Backlog → Todo → In progress → In review → Done です。

- `/issue-new <やりたいこと>`: Claude Code が Issue の下書きを作り、人が会話で承認すると Todo にして、そのまま着手します。承認したことは Issue のコメントに残ります。
- `/issue-run <Issue 番号>`: 着手から PR、審査、マージまでを、人を待たずに進めます。止まるのは、人の判断が要る点に当たったときと、審査で決着がつかないときだけです。人が Backlog から Todo にした Issue や、止まった Issue の続きにも使います。
- `/pr-merge <PR 番号>`: 審査とマージです。`/issue-run` が続けて行います。Dependabot の PR には、これを直接使います（週 1 回は、人が起動しなくても始まります。下の「週 1 回の定期の起動」）。

審査は 3 つです。レビュアーエージェント（`.claude/agents/reviewer.md`。読み取り専用で、PR の説明を受け取らず、Issue の完了条件と業務ルールに照らす）、正しさの審査、組み込みの `/security-review`（`kit.config.json` の `securityReviewPaths`（アプリのコードとガードのファイル。下の「ガードの目的」）を変えた PR だけ）です。正しさの審査は、`kit.config.json` の `codeReview` にコマンドを書けば、それで行います（後ろに審査の入力のパスを付けて実行し、標準出力が審査の結果）。別のモデルなど、OS やログインが要り、どの環境にもあるとは限らない審査を、無い環境でも開発を止めずに使うためです。書かないときと、コマンドが使えないこと（道具が無い、上限に当たった、モデルが使えないなど）を終了コード 3 で知らせたときは、組み込みの `/code-review` で行い、戻した理由を審査の結果のコメントに書きます。使えないときにほかのモデルへ替えて続けることはしません（2026-12-13 に決定、#156）。マージを止めるのは、レビュアーエージェントの止める指摘（書いた側は絞り込まない）と、正しさとセキュリティの審査の指摘のうち PR が持ち込んだ実際の不具合・脆弱性・秘密や個人情報の漏れ・業務ルール違反・完了条件の未達（確かめるテストが無いことを含む）だけで、それ以外の指摘は扱いません。`kit.config.json` の `mutation` に書いた対象のファイルを変えた PR では、審査の前に `kit/review-input.mjs` が変えた行だけに変異を当て（ミューテーションテスト）、生き残った変異の一覧をレビュアーエージェントに渡します。業務ルールか守りの判定に当たるものは、テストの穴として止める指摘になります。変異を当てるあいだは作業ツリーのファイルを書き換えることがあるので、手元の確かめと審査はその後に始めます（2026-12-13 に決定、#150）。直したあとの 2 回目は、前の回から変えたところだけをレビュアーエージェントで確かめ、それでも直らなければ人に判断を求めます（往復を増やさないため。#74）。この仕組みを書き出した先のプロジェクトでは、元の版と同じファイルを審査から外します（下の「ほかのプロジェクトへ書き出す」）。

Claude Code がマージするときは、マージの関門（`.claude/hooks/merge-gate.mjs`）が、レビューしたコミットで手元の確かめ（`local-test`。`node kit/verify.mjs` が記録する）とエージェントレビュー（`agent-review`。`kit/review-record.mjs` が記録する）の両方が合格していること、`local-test` を確かめたときの `main` が今の `main` と同じこと、審査した PR の差分の指紋（変えたファイルごとの、変更前後の blob とモード。`git diff --raw`）が今の差分と同じことを確かめます。審査したのは PR の差分なので、ほかの PR がマージされて `main` が進んだときは、`main` を取り込み、合格を新しいコミットに引き継いで（`node kit/review-record.mjs <PR> --carry <前の SHA>`。PR の差分が同じときだけ引き継げる）、`node kit/verify.mjs` だけをやり直します（審査はやり直さない。#118）。関門は柵で、抜けられる場合があります（下の「`main` を守っているものと、その限界」）。

Dependabot が毎週（月曜の朝）作る依存の更新の PR（設定は .github/dependabot.yml。Node のプリセットにある）には Issue がありません。公開から 7 日たった版だけを PR にし（公開の直後に取り下げられる版を避けるため。セキュリティ更新は待たずに届く）、minor・patch は 1 つの PR に、メジャー版はパッケージごとの PR に分けます（承認を待つメジャー版が、ほかの更新を止めないように。開いておける PR は 10 まで。2026-12-13 に決定、#115）。`/pr-merge` は、コミットがすべて Dependabot の PR に限って、依存の更新の観点（`.claude/skills/pr-merge/dependency-review.md` と、このリポジトリに固有の観点 `kit.config.json` の `docs.dependencyReview`）で審査し、合格すれば Claude Code がマージします。メジャー版（0.x はマイナー版）の更新、インストール時のスクリプトを許したパッケージの版の変更、インストール時のスクリプトを持つパッケージの追加だけは、人の承認を得てからマージします（2026-12-12 に決定、#80）。直すべき点があれば、Dependabot のブランチには手を入れず、人に判断を求めます。

Claude Code 向けの文書（`CLAUDE.md` と `.claude/` の Markdown）が膨らまないように、検査（`kit.config.json` の `commands.check`）の `kit/check-docs.mjs` が、文字数の上限・実在しないパス・スキルの frontmatter を確かめます。規則を足すときは、まず型・lint・テスト・フックで止められないかを考え、文書には Claude がコードから分からないことだけを 1 か所に書きます。上限を上げるときは、PR の説明に理由を書きます（審査で見ます）。開発の仕組みの振り返り（`/process-review`）では、Claude Code が直近 30 日の数字（`node kit/metrics.mjs`。マージまでの時間、2 回目の審査の割合、文書の文字数、検査の所要時間など。毎回計算し、保存しない）と、繰り返した審査の指摘から、規則を構造に移すか文書から消す案を最大 3 件出し、人が選んだものだけを起票します。結果の要約は、リポジトリではなく Project の状態更新に、`## 振り返り` で始まる本文で残します（#126）。振り返りは、前回から 30 日たっていれば（`node kit/project.mjs --review-due` が 0）、人がふだん使う `/issue-run` と `/issue-loop` の最後に Claude Code が自動で行います。そのときは人がそばにいて案を選べるので、新しい定期の起動は作りません（2026-12-13 に決定、#139）。`/issue-loop` では作業者は行わず、起動役が最後のまとめの後に 1 回だけ行います。人が `/process-review` を打っても始まります。

### 週 1 回の定期の起動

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

### `main` を守っているものと、その限界

GitHub の ruleset とブランチ保護は使っていません（非公開リポジトリ × Free プランでは使えないため。2026-12-11 に、有料プランにも公開にもせず、手元の仕組みと CI だけで運用すると決めました）。守っているのは次の 5 つです。通す条件と手順の正本は、表の括弧の中のファイルです（審査と記録の順番は `.claude/skills/pr-merge/SKILL.md`）。

| 守り | すること |
| --- | --- |
| pre-push フック（`.githooks/pre-push`） | `main` への直接の push を拒否する。git の `core.hooksPath` を `.githooks` にすると有効になる（どこで設定するかは、プロジェクトの準備の手順に書く） |
| permissions の拒否（`.claude/settings.json` の `deny`） | Claude Code が、pre-push フックやコミットのフックを外すオプション・設定（`core.hooksPath`）を使うコマンドと、force push を実行することを拒否する |
| マージの関門（`.claude/hooks/merge-gate.mjs`。判定は `kit/gate.ts`） | Claude Code のマージを、手元の確かめ（`local-test`）と審査（`agent-review`）に合格した中身のときだけ通す。マージで入る中身と、確かめ・審査した中身を同じにするため。API からのマージと、合格の記録への直接の書き込みも止める |
| 手元の確かめ（`node kit/verify.mjs`） | PR のブランチで、依存を入れて、通しの確かめ（e2e を含む）と秘密の値の検査を行い、合格を `local-test` として記録する。PR では CI を動かさないので、マージの前の確かめを手元で行うため |
| CI（GitHub Actions のワークフロー `ci`） | GitHub Actions を節約するため、PR では動かさず、`main` への push（マージ）と手動のときだけ、きれいな環境で依存の入れ直し・検査（`commands.check`）・秘密の値の検査を行う。e2e は手元の確かめだけで行う（2026-12-12 に決定、#85） |

限界:

- GitHub の画面や、Claude Code を通さない端末からのマージは止められません。`local-test` や審査の合格が無くても、画面からはマージできます。画面でファイルを直接編集して `main` にコミットすることも止められません。
- マージの関門はコマンドの文字列で判定するので、シェルの書き方によっては抜けられます。逆に、関係のないコマンドでも、文字列が当たると止めることがあります（`gh api` とパスの `/merge` が 1 つのコマンドに入っているときなど）。
- `gh api` で `main` を直接書き換える経路は、関門では止めていません。Claude Code の動かし方（`defaultMode`）で変わり、auto mode なら auto mode の判定に、ふだんの動かし方なら、許可していないコマンドのたびに人が確かめることに任せています。
- 合格の記録（`local-test`・`agent-review`）は手元で書くので、GitHub Actions が記録していた以前の `ci` と違い、記録の API を呼べば偽れます。Claude Code が `gh api` で直接書き込むコマンドは関門が止めます（文字列の照合なので、書き方によっては抜けられます。以前は statuses の API を permissions で許可していて、その `*` がパスの `..` で refs など別の API にも当たったので、2026-12-13 に許可ごと外しました。#38・#118）。`agent-review` は、`/pr-merge` の手順で Claude Code 自身が記録します（permissions で許可しています）。審査を経ずに記録しても止める仕組みは無く、手順を守ることに頼っています。関門が確かめるのは、審査の後に PR の差分を変えていないことまでです。
- 手元の環境だけで通る失敗（入れ直していない依存など）は、マージの後の `main` の CI で見つけます。`main` の CI が赤になったら、次の作業より先に直します（`/issue-run` の最初に確かめ、Priority high で起票する）。
- Claude Code は、マージの関門と手元の確かめ（上の表のファイル）や permissions の設定（`.claude/settings.json`）を、人の承認なしに変えられます（2026-12-13 に、依存のファイルのほかは編集の承認を外すと決定、#98）。関門を緩める変更は、PR の審査（ガードのファイルを変えた PR では `/security-review` も。「ガードの目的」）で見つけるしかありません。`.claude/settings.json` の拒否を自分で消すことや、許可しているコマンドの中身（`kit.config.json` の `commands` が呼ぶスクリプトなど）を書き換えることもできますが、意図的なすり抜けとして追いません（「ガードの目的」。同じユーザーで動くテストなどのコードは、もともと秘密のファイルを読めるので、守りの強さは変わりません）。
- pre-push フックは、`git push --no-verify` や `core.hooksPath` の変更で外せます。Claude Code には permissions でこれらを含むコマンドを拒否していますが、文字列の照合なので書き方によっては抜けられます（git の設定名は大文字小文字を区別しないので、`core.hookspath` と書けば当たりません）。人の操作は止めません。

### 秘密の値とガードの設定を守っているものと、その限界

実際の秘密の値は、リポジトリ（Claude Code の作業ディレクトリ）の外に置き、それを読むことは Claude Code の permissions でも止めます（deny）。置き場所と拒否の一覧は、このリポジトリに固有のことなので、`CLAUDE.md` から辿れる文書に書きます。ガードの設定（`.claude/` など）の編集は止めず、PR の審査で見ます（2026-12-13 に決定、#98。人を待たずに進める作業が、編集の承認で止まらないようにするため）。依存の追加・更新（依存を入れるコマンドと、依存のファイルの編集）だけは、その場で人の承認が要ります（`.claude/settings.json` の `permissions.ask`）。Node のプリセットの依存の入れ方（kit/npm-install.mjs と、依存を足すときと CI の入れ方が読む `.npmrc`）は、インストール時のスクリプトを、依存のファイルで許したパッケージのものだけ動かします。断ったパッケージのものは動かさずに入れ、許すとも断るとも書いていないパッケージが持っていれば、どれも動かさずに止めます（許すか断るかは、依存のファイルの編集なので人が決める。#155・#160）。

限界:

- 秘密の値のファイルは、Claude Code と同じユーザーの権限で読めます。作業ディレクトリの外に置けば、作業ディレクトリを走査する道具（整形・秘密の値の検査・リポジトリの中の検索など）がうっかり読むことは無くなります。ただし、同じユーザーで動くコード（フック、Claude が書いたテストなど）は、ホームの下のファイルも読めます。Claude Code の Bash から読むことを止めているのは permissions の拒否（柵）で、パスの文字列で判定するので、ホームの下を広く検索するコマンドなどには当たりません。逆に、このパスを書いただけのコマンド（コミットの件名など）も止まるので、本文はファイルで渡します。
- permissions は、ツールの呼び出しとコマンドの文字列で判定します。名前をぼかしたコマンドで秘密を読むことは止まりません。Claude Code の動かし方（`defaultMode`）で変わり、auto mode なら auto mode の判定に、ふだんの動かし方なら、許可していないコマンドのたびに人が確かめることに任せ、どちらでもレビューで見ます。
- Claude Code のフック（`.claude/hooks/`）は、Claude と同じ権限で動きます。Stop フックは、作業ツリーに変更が残っているとき（`git status --porcelain` が空でないとき）だけ検査（`commands.check`。テストを含む）を実行します（`kit/review-input.mjs` が変異を当てている途中は、作業ツリーが変異を埋め込んだ中身なので行いません）。そのため、Claude が書いたテストのコードも、人の操作なしに動きます。
- Claude Code のサンドボックスは使っていません。Bash のコマンドだけを囲う仕組みで、秘密の値が作業ディレクトリにある限り、フックなどからは守れず、合わせるための変更が増えるためです（2026-12-12 に決定）。代わりに、秘密の値をリポジトリの外に置きます（#37）。

### ガードの目的

lint の層の規則、permissions、フック、マージの関門は、人や Claude のうっかりを止める柵として置いています。意図的にすり抜ける書き方（`../../src/` を経由する import、`core.hookspath` のような大文字小文字の違い、gh のエイリアスなど）までは追いません。文字列の照合と lint では原理的に防ぎきれず、塞ぐたびにレビューで別の書き方が見つかって、Issue が増え続けたためです（2026-12-12 に決定）。抜け道は、事故で書いてしまう形のときだけ問題として扱います。

ガードのファイルは、`kit.config.json` の `securityReviewPaths` に書いたもの（`CLAUDE.md`・`.claude/`・`.githooks/`・`.github/`・`kit/`・`kit.config.json`・依存のファイル・lint と型と整形の設定など。アプリのコードも同じく見る）です。これらを変えた PR は、`kit/review-input.mjs` が `/security-review: 要る` と出し、`/pr-merge` が `/security-review` でも見ます。編集に人の承認が要るのは、依存のファイル（`dependencyFiles`）だけです（#98）。

破られると取り返しがつかない次のものは、柵に頼らず、置き場所と権限で守ります。このリポジトリでの置き場所と、拒否しているコマンドの一覧は、`CLAUDE.md` から辿れる文書に書きます。

| 守るもの | 守り方 |
| --- | --- |
| 実際の秘密の値 | 作業ディレクトリの外に置く。同じユーザーの権限で読めるので、Claude Code の Bash からの読み込みは permissions の拒否（柵）でも止める |
| 本番（デプロイ、秘密の登録など、本番に届く操作） | 人だけが行う。ふだんは Claude Code が動く端末に本番の認証情報を置かず、本番の操作のときだけ人がログインし、終わったらログアウトする。ログインしているあいだは Claude と同じユーザーの権限で読めるので、そのあいだは Claude Code で作業しない。permissions の拒否（柵）も残す。文字列の照合なので、拒否した語を書いただけのコマンド（コミットの件名など）も止まる。本文はファイルで渡す |
| `main` | PR と、手元の確かめ・審査を通す（「`main` を守っているものと、その限界」） |

### Issue の優先度

作業中や審査で見つけた範囲外の問題は、以前からのバグも含めて、下の表で high 以上（critical・high）に当たるものを Claude Code が起票し、Priority を付けて Backlog に置きます。middle・low は起票せず、PR に 1 行で記録するだけです（下の「起票の手順」）。Priority を見直して Todo に動かすのは人です。`/issue-new` で起票する Issue も、下書きの承認のときに人が Priority を決め、起票と同時に付けます（#102）。

Priority は Project の「Priority」欄の 4 段階で、色でも見分けられます。

| Priority | 色 | 当てはまるもの | いつ直すか |
| --- | --- | --- | --- |
| critical | 赤 | セキュリティの穴、秘密・確認コード・個人情報の漏れ、データの破損・消失、費用の悪用 | 本番に出す前に必ず（出ていれば最優先） |
| high | 橙 | 会員が使えない・困る不具合（500、ログインできない）、影響が限られる個人情報の表示、開発の流れや守りがふだんの使い方で正しく働かない問題（意図的なすり抜け方は除く。「ガードの目的」） | 次に出すまでに |
| middle | 黄 | 会員への影響が小さい不具合、開発環境の不具合 | 計画して |
| low | 青 | 表示・文言の小さな改善、念のための整備、閉じてよいもの | 余裕があるときに |

起票の手順（Claude Code が行う。その PR では直さない）:

1. `gh issue list --state open --search "<語>"` で重複を探す。あればその Issue にコメントを足して終える
2. 種類に合う `.github/ISSUE_TEMPLATE/` のファイルの `label` を見出しにして本文を書き、先頭に見つけた経緯と、その作業が持ち込んだか以前からかを書く。`gh issue create --type <Bug|Feature|Task>` で起票する
3. `node kit/project-status.mjs <番号> <critical か high>` で Project に入れて Priority を付ける。Status は Backlog のまま（Todo にしてよいのは、人が承認した要件だけ）

起票するのは、critical・high に当たり、再現か該当するコードで確かめたものだけです。middle・low と、確かめられなかった疑い（Priority の案と足りなかった情報を添える）は起票せず、1 行で残します（作業中に見つけたものは PR の Scope に、審査で見つけたものは PR コメントに）。

### ほかのプロジェクトへ書き出す

この開発の仕組みは、言語を問わず、ほかのプロジェクトへ写せます（#127）。持ち出すファイルは `kit/manifest.json` に書きます。中核は `kit/`、`.claude/` のスキル・エージェント・フック、`.githooks/`、Issue と PR のテンプレート、この文書と、権限とフックの中核 `kit/settings.core.json` です。言語ごとの設定はプリセットに分けます（今は Node.js と TypeScript の `node`。依存の入れ方、整形・lint・型の設定の基本、Dependabot、main の CI、ミューテーションテスト）。プリセットに書いたファイルは、中核のディレクトリの中にあっても中核に入れません。どのコマンドも、元のリポジトリで実行します。

```sh
node kit/export.mjs <コピー先> [--preset node]            # 書き出す（新しいプロジェクト、既存の開発環境）
node kit/export.mjs <コピー先> --update                   # 書き出した先を、今の版に上げる（記録したプリセットを使う）
node kit/export.mjs <コピー先> [--preset node] --diff     # 違いを見る
```

- 書き出すと、コピー先に無いファイルだけを写し、`kit.config.json` のひな形、`.claude/settings.json`（`kit/settings.core.json` と、選んだプリセットの規則を足し合わせたもの。Node のプリセットは、依存の追加・更新を `permissions.ask` に入れる）、写した元のコミット・選んだプリセット・元のリポジトリの名前（`.kit-version`。名前は元の git の origin の URL から読む）を書きます。すでにあるファイル（シンボリックリンクを含む）は上書きせず、その一覧を出します。`.claude/settings.json` がすでにあれば（既存の開発環境）、足りない規則（allow・ask・deny・フック・プラグイン）だけを足し、既存の規則と値は残します。リンクをたどるとコピー先の外になる場所には書きません。Issue のテンプレートの `projects` は、コピー先の `kit.config.json` の Project にします（まだひな形なら、その行を消します）。
- `--update` は、`.kit-version` に記録したプリセットを使います（`--preset` か `--no-preset` を付けて記録と違えば止まります。記録の無い古い形の `.kit-version` では、書き出したときと同じ `--preset` か、プリセットを使っていなければ `--no-preset` を付けます）。`.kit-version` の版のときのまま（手元で変えていない）のファイルを今の版で上書きし、今の版で増えたファイルを写し、`.claude/settings.json` に足りない規則を足して、`.kit-version` を今のコミットにします（元のリポジトリの記録が無ければ入れます）。手元で変えたファイルは上書きせず、`.kit-version` の版からの手元の違いと今の版との違いを出して 1 で終えます（取り込むところは手で直す）。書けなかったファイル（リンクをたどるとコピー先の外になるものなど）は、その中身の版といっしょに `.kit-version` に残して 1 で終え、次の `--update` で写し直します。`.claude/settings.json` がシンボリックリンクなどで足りない規則を足せなければ、その規則を出して 1 で終えます（手で足す）。今の版で無くなったファイルは消さずに一覧を出します。元のリポジトリに `.kit-version` のコミットが要ります。
- コピー先の `/pr-merge` は、PR が変えたファイルのうち、元のリポジトリで審査を終えた中身のまま届いたものを、正しさの審査と `/security-review` から外します（2026-12-14 に決定、#167。コピー先では直せないのに、止める指摘が出るたびに止まるため）。
  - 外すのは、次をすべて満たすファイルだけです（`kit/review-input.mjs` が `gh` で元のリポジトリを読んで見分ける）。PR の `.kit-version` のコミットが、元の `main` に入っていて、コピー先の `main` の版か、その後の版である。選んだプリセットで届くファイルで、中身とモードがそのコミットのものと 1 字も違わない。PR の前に、コピー先で手元の変更が無かった。元のリポジトリの名前は、PR ではなくコピー先の `main` の記録から読みます。1 つでも確かめられないこと（記録が無い、元を読めない、PR が元のリポジトリの記録か、見分けるスクリプトを元と違うものに変えている、など）があれば、1 つも外さずに全部を審査し、理由を出します。
  - 残り（`.claude/settings.json`、`kit.config.json`、Project の行を書き換えて届ける Issue のテンプレート、手元で変えたファイルなど）は、今までどおり審査します。レビュアーエージェントには、残りの差分と外したファイルの一覧を渡し、完了条件と守りは一覧のファイルも含めて見ます。残りが `.kit-version` だけなら、正しさの審査は省きます（版と元のリポジトリは、スクリプトが確かめ終えている）。組み込みの審査は外したファイルも読みうるので、それだけに原因のある指摘は止めずに 1 行で残します（直すのは元のリポジトリ）。手元の確かめは、いつもどおり全部を行います。
  - 限界: 審査では PR の版のスクリプトが動くので、「同じ」と答えるように書き換えた PR は見分けられません（審査の手順そのものを書き換えられるのと同じで、意図的なすり抜けとして追わない。「ガードの目的」）。元の審査が見落とした問題は、コピー先でも見つかりません。
- コピー先では、人が次を行います: GitHub の Project を作り、Status（Backlog・Todo・In progress・In review・Done）と Priority（下の「Issue の優先度」）の欄を用意する。Project の Settings の Workflows で、組み込みのワークフロー「Item added to project」（Status を Backlog に）と「Item closed」（Status を Done に）を有効にする（gh で作った Project では無効のままで、API では有効にできない）。`kit.config.json` を埋める（書き出したときに埋める項目が出る）。業務ルールの文書と `CLAUDE.md` を用意する。`kit.config.json` の `commands`（ミューテーションテストを使うなら `mutation` も）が呼ぶコマンドを用意する（プリセットの設定が使う道具を入れるのは、依存の追加なので人の承認が要る）。プリセットを使わないときは、依存を入れるコマンドと依存のファイルの編集を `.claude/settings.json` の `permissions.ask` に足す。git の `core.hooksPath` を `.githooks` にする。
- `--diff` は、コピー先のファイルと今の中核（と選んだプリセット）の違いを、ファイルごとに出します。`.claude/settings.json` は、`kit/settings.core.json`（と選んだプリセット）の規則のうち、コピー先に無いものを出します。秘密の値（認証のトークンなど）を書くことのある `.npmrc` は、`--diff` でも `--update` でも、違いの行を出さずに違うことだけを知らせます（画面と Claude Code の会話に値が入らないように）。
- 中核に、このリポジトリの名前・owner やアプリの道具の名前が混ざると、コピー先で動きません。このリポジトリの単体テスト（test/kit-export.test.ts）が、一時的なディレクトリへ書き出して止めます。中核の文書には中核のファイルのパスだけを書きます（書き出した先で `kit/check-docs.mjs` が通ることも、同じテストで確かめます）。

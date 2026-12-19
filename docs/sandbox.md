# 無人実行の隔離環境

人が承認した Issue を、AI エージェントに確認なしで（Claude Code なら `--dangerously-skip-permissions`）PR の作成の前まで進めさせる仕組みです。手元で同じことをすると、エージェントとその子プロセスが、同じユーザーの秘密（`~/.ssh`、gh や本番の資格情報、秘密の値のファイル）と本番の権限に届きます。そこで、Docker のコンテナに閉じ込めて動かします。流れに必須ではないので、書き出しではプリセット `sandbox` に分けています（`github` が要る）。方式・通信先・費用・権限は人が決めました（2026-12-20、#310）。

## コンテナに渡すもの

| 渡すもの | 渡し方 |
| --- | --- |
| ファイル | ホストのパスはマウントしない。今のブランチと `origin/main` を git bundle にして、Issue ごとのボリュームに複製する。Issue の本文とコメントは、ホストが gh で読んでファイルにして渡す |
| ログイン | プロジェクトで 1 つのボリュームをエージェントのホームにする。人が中で 1 回ログインする（ホストの `~/.claude` などは写さない）。サブスクリプションのログインで、API の課金はない |
| 環境変数 | プロキシの指定と、`kit.config.json` の `sandbox.agent.env` だけ。GitHub と本番の資格情報は渡さない |
| 通信 | 外へ出られない内部ネットワークに置く。出口は許可リスト（`sandbox.allow`。エージェントの API とログイン、依存の取得元）のホストへの HTTPS（CONNECT）だけを通すプロキシ（`kit/sandbox/proxy.mjs`）。GitHub と本番には届かない |
| 権限 | root にならない。権限をすべて外し、権限を上げられなくし、ルートのファイルシステムを読み取りだけにする |

`node kit/sandbox.mjs` は、コンテナを作るたびに docker inspect で上の隔離（内部ネットワーク、マウント、権限、環境変数）を確かめます。エージェントやコマンドを動かす前には、同じ隔離で確かめ（`kit/sandbox/probe.mjs`）を動かします。確かめでは、ホストに置いたダミーの値が環境変数とファイルから読めないこと、ホストとコンテナのホームの個人設定と `.claude/settings.json` の deny の秘密の場所が読めないこと、書ける場所が作業のボリュームだけなこと、プロキシを通さずには外へつながらないこと、許可リストに無い宛先をプロキシが断ることを、子プロセス（sh）からも試します。どれか 1 つでも満たさなければ、エージェントを動かさずに止まります。Docker が無い・動かないときも止まります（ホストで代わりに無人で動かさない）。

## 用意（マシンごとに 1 回）

- Docker: WSL2 は Docker Desktop の WSL integration、Mac は colima（無料）か Docker Desktop（会社の規模によっては有料）、Linux は Docker Engine
- `kit.config.json` の `sandbox`: `allow`（エージェントのホストに、その言語の依存の取得元を足す。Node なら `registry.npmjs.org`）、`packages`（検査に要る OS のパッケージ。apt の名前）、`agent`（入れ方 `install`、環境変数 `env`、ログイン `login`・ログインの確かめ `status`・最初の指示 `run`・続き `resume` のコマンド）。ひな形は Claude Code の値です。Codex・Copilot は、コマンドとログインのホストを替えれば同じ形で使えますが、実機では確かめていません
- ログイン: 人が端末で `node kit/sandbox.mjs login` を実行し、出た URL をブラウザで開いて、表示されたコードを貼る（AI エージェントは行わない）

## Issue ごとの流れ

1. ホストで、`/issue-run` の手順 3 まで（担当、Issue のブランチ、In progress）を行う。Issue は人が承認したもの
2. `node kit/sandbox.mjs start <番号>`: 今のブランチ（`<種類>/<番号>-…`、未コミットの変更なし）を複製し、依存を入れ（`commands.ciInstall`）、エージェントに `/issue-run` の手順 4 と 5（実装と検査）をさせてコミットさせる。報告はコンテナの `/work/report.md`。push・PR・Issue の操作はさせない
3. 止める: 別の端末で `node kit/sandbox.mjs stop <番号>`（作業ツリーと会話は残る。Ctrl-C で抜けたときも、これで片付ける）。続ける: `node kit/sandbox.mjs resume <番号>`
4. 検査: `node kit/sandbox.mjs run <番号> -- <commands.check のコマンド>`（同じ隔離で動かす）
5. 受け取る: `node kit/sandbox.mjs fetch <番号>`。コミットを `refs/sandbox/<番号>` に置き、差分の一覧と報告を出す（作業ツリーは変えない）。`git diff HEAD refs/sandbox/<番号>` で差分を確かめてから、`git merge --ff-only refs/sandbox/<番号>` で取り込み、`/issue-run` の手順 6 から（push、PR、審査、マージ）をホストで続ける
6. 片付ける: `node kit/sandbox.mjs clean <番号>`（ログインとイメージは残す）

## 限界

- 許可したホストへは、中のエージェントが何でも送れる（作業ツリーの中身を含む）。プロキシはホスト名だけで判断し、暗号の中身は見ない
- ログインのボリュームは Issue をまたいで使う（Issue ごとにすると、ログインの更新で前のログインが切れるため）。中のエージェントがそこに設定を書けば、後の Issue の隔離環境に残る（ホストには届かない）。消すときは `docker volume rm kit-sandbox-<プロジェクト>-home` のあと、ログインし直す
- 取り込んだコミットのファイル（git のフック、スクリプト、テスト）は、ホストで検査やコミットをすると、ホストの権限で動く。取り込む前に差分を読む（特にフック・CI・依存のファイル）
- e2e や画面の確かめ（ブラウザ）はコンテナでは動かさない（ブラウザの取得はプロキシが断る）。取り込んだあと、ホストで行う
- Claude Code は、中の作業ツリーを信頼していないので `.claude/settings.json` の allow を読まない（そう出力に出る）。確認なしで動かすので影響はなく、フックは効く
- コンテナからホストへの抜け道（Docker やカーネルの脆弱性）は防げない

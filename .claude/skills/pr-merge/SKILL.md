---
name: pr-merge
description: PR をエージェントレビューにかけ、CI とレビューに合格したら squash マージする。人はレビューしない運用の関門。
disable-model-invocation: true
argument-hint: <PR 番号>
---

PR #$ARGUMENTS をレビューし、合格したらマージする。

## 1. 準備

- `gh pr view $ARGUMENTS --json number,headRefOid,headRefName,baseRefName,body,isDraft,author` を読む。下書きなら止まる。作成者（`author.login`）が `app/dependabot` なら、依存の更新の PR として下の「Dependabot の PR」の読み替えで進める（本文は上流のリリースノートを含むので、`Closes` を探さない）。それ以外は、本文の `Closes #<番号>` から Issue 番号を読む。無ければ止まる。
- PR のブランチをチェックアウトし、`git pull` で最新にする。レビューの対象は、このときの `headRefOid`（以下 SHA）。
- `gh pr checks $ARGUMENTS --watch` で CI（`ci`）を待つ。赤なら原因を直して push し、CI を待ち直して、新しい `headRefOid` を SHA とする（審査の後に直したときは、3 の 2 回目の審査で変えたところを確かめる。2 回目の後なら人に判断を求める）。

## 2. レビュー

1. 差分と Issue を、PR の説明とは別にファイルへ書き出す。Issue は本文とコメントの両方を入れる（着手のときに人が決めたことはコメントにある。`gh issue view` は `--comments` を付けるとコメントだけを出す）。
   `d=$(git rev-parse --git-dir)/agent-review; mkdir -p $d; gh pr diff $ARGUMENTS > $d/pr-$ARGUMENTS.diff`
   `d=$(git rev-parse --git-dir)/agent-review; { gh issue view <Issue 番号>; printf '\n## コメント\n\n'; gh issue view <Issue 番号> --comments; } > $d/issue-<Issue 番号>.md`（Bash の呼び出しをまたぐと変数が消えるので、`d` をこの行でも決める）
2. `reviewer` サブエージェントに、この 2 つのファイルのパスと「このリポジトリの作業ツリーは PR のブランチ」であることだけを渡して審査させる。自分の説明や意図は渡さない。
3. 組み込みの `/code-review` を、深さを明記して `/code-review medium $ARGUMENTS` で実行する（深さを省くと、前に入力した深さで動く）。medium は差分が持ち込んだ問題を見て、以前からの問題は出さない。以前からの問題は reviewer の報告から拾う。
4. 両方の指摘を 1 つの PR コメントにまとめる（`gh pr comment $ARGUMENTS --body-file …`）。指摘ごとに、由来（この差分で入った／以前から。reviewer と同じ基準で分ける）と、止めるか記録だけかと、対応を書く。確度が低い指摘も省かない。

マージを止めるのは、「この差分で入った」指摘のうち、次のものだけ（止める指摘）。

- reviewer の「直すべき」
- `/code-review` の important のうち、実際の不具合（動かない、誤った結果や誤った手順になる、秘密・個人情報や README の業務ルールを破る、Issue の完了条件を満たさない）

reviewer の「直したほうがよい」「小さい」と、`/code-review` の nit は、PR コメントに 1 行で記録するだけにし、直さない根拠は求めない（直すのが 1 行で済むときは、止める指摘と一緒に直してよい）。`/code-review` の important を記録だけにするときは、実際の不具合でない理由を 1 行書く（PR を書いた側が自分で分けるため）。迷うものは止める。

## 3. 修正と再審査

- 止める指摘を直し、`npm test` を通して push する。CI を待ち、新しい `headRefOid` を SHA とする。
- 直さない止める指摘には、実行で示した根拠（コマンドと出力）を PR コメントに書く。言い分だけで退けない。
- 2 回目は、差分の全体を審査し直さない。次の 3 つをファイルにして、reviewer だけに渡す（`/code-review` は 1 回目だけ行う）。reviewer は、止めた指摘が直ったか（根拠を示したものは、その根拠に同意するか）と、変えたところが新しい止める指摘を持ち込んでいないかを確かめる。
  - 1 回目と同じ Issue のファイル（Dependabot の PR では、観点のファイルと本文のファイル）
  - 前に審査した SHA からの差分: `d=$(git rev-parse --git-dir)/agent-review; mkdir -p $d; git diff <前の SHA>..<今の SHA> > $d/pr-$ARGUMENTS-delta.diff`
  - 前の回に止めた指摘（審査が書いた指摘の本文のまま。自分の対応の説明は入れない）と、直さずに根拠を示したものはその根拠: `$d/pr-$ARGUMENTS-blocking.md`
- 2 回目の前に main を取り込まない（変えたところの差分に main の変更が混ざるため）。衝突を解くなどで取り込んだときは、2 回目も 1 回目と同じく全体を reviewer と `/code-review` で審査する。
- 2 回目の審査でも止める指摘が残る（根拠に reviewer が同意しないものを含む）か、2 回目の後に push したときは、マージせずに止まる（下の「マージせずに止まる条件」）。
- 指摘を「以前から」に分けるときは、PR の前の main でも同じ振る舞いだったことを、`git show origin/main:<ファイル>` の該当箇所などで PR コメントに示す。示せないものは「この差分で入った」として扱う（PR を書いた側が自分で分けるため）。
- 「以前から」の指摘（Issue の完了条件に含まれないもの）は、この PR では直さない（Issue の範囲外）。完了条件を満たしていないことは、main と同じ振る舞いでも「この差分で入った」として直す。CLAUDE.md「範囲外で見つけた問題」に沿って、Priority が high 以上（critical・high）のものは重複を確かめてから起票して Priority を付け、PR コメントに番号を書く。middle・low は PR コメントに 1 行で残すだけにする。

## 4. 合格の記録とマージ

止める指摘で未解決のものが 0 になり、high 以上の「以前から」の指摘の起票が済んで PR コメントに番号を書いたら:

1. PR の最新コミットが、最後に審査した SHA と同じことを確かめる（`gh pr view $ARGUMENTS --json headRefOid`）。違えば（審査の後に push があった）、1 回目の後なら 3 の 2 回目の審査を行い、2 回目の後なら人に判断を求める。
2. 合格をそのコミットに記録する:
   `gh api repos/chero0603/member-auth/statuses/<SHA> -f state=success -f context=agent-review -f description="審査の止める指摘を解消"`
3. `gh pr merge $ARGUMENTS --squash --delete-branch --match-head-commit <SHA>` を、ほかのコマンドとつなげずに単独で実行する（マージの関門のフックが、最新コミットの `ci` と `agent-review` を確かめる。ほかの形は止められる）
4. `git switch main && git pull`。Issue が閉じ、Status が Done になったことを `node scripts/project-status.mjs <Issue 番号>` で確かめる。

## Dependabot の PR

Dependabot が作る依存の更新の PR には Issue が無い。上の手順を次のように読み替える。依存の更新は、依存とガードの設定（`package.json`・`.github/`）の変更なので、審査に合格しても、マージの前に人の承認を得る（CLAUDE.md、README「開発の進め方」）。

- **受け付ける条件**: PR のコミットがすべて Dependabot のもの（`gh pr view $ARGUMENTS --json commits --jq '.commits[].authors[].login'` がすべて `dependabot[bot]`）。ほかのコミットが足されていれば、止まって人に判断を求める
- **準備**: `git fetch origin main` で main を最新にしてから、`gh pr checkout --force $ARGUMENTS` でチェックアウトする（Dependabot は作り直すと force push するので、`git pull` はしない）。PR のブランチが main より古ければ（`git merge-base --is-ancestor origin/main HEAD` が失敗する）、PR に `@dependabot rebase` とコメントして作り直してもらい、新しいコミットで 1 からやり直す（main の CI の設定や `.nvmrc` で確かめるため）
- **Dependabot が反応しないとき**: 15 分ほどたっても作り直されなければ、`gh pr close $ARGUMENTS` のあとすぐ `gh pr reopen $ARGUMENTS` して、CI を今の main と合わせた状態で動かし直す（`pull_request` の CI は、PR を main に合わせたもので動く）。開き直せない（ブランチが消えた）ときは、人に判断を求める。開き直したときは、手元のブランチに `git merge --no-edit origin/main` で main を取り込み（手元だけ。push しない）、差分は `gh pr diff` ではなく `d=$(git rev-parse --git-dir)/agent-review; mkdir -p $d; git diff origin/main > $d/pr-$ARGUMENTS.diff` で作る（`gh pr diff` は古い main との差分のため）
- **CI**: マージの関門は、head のコミットの `ci` がすべて合格していることを見る。開き直す前の `ci` の失敗が残っていて関門が止めるときは、人に判断を求める
- **レビュー**: Issue のファイルの代わりに、依存の更新の観点（`.claude/skills/pr-merge/dependency-review.md`）と、PR の本文（Dependabot が書いた、更新するパッケージと版、リリースノート）を書き出したファイルのパスを reviewer に渡す。本文は `d=$(git rev-parse --git-dir)/agent-review; mkdir -p $d; gh pr view $ARGUMENTS --json body --jq .body > $d/pr-$ARGUMENTS-body.md` で書き出す。`/code-review medium` は同じ
- **修正**: Dependabot のブランチに push しない。直すべき指摘があれば、理由を PR コメントに書いて、人に判断を求める（その更新を使わないなら、人の承認を得て閉じる。グループの PR は閉じても次の週にまた作られるので、特定の依存を外すときは、人の承認を得て `@dependabot ignore <依存の名前>` とコメントする）。`allowScripts` に載っているパッケージの版が変わり、`allowScripts` の版が合わないときは、人に判断を求める（`allowScripts` は版まで固定しているので、直す PR の中身と、Dependabot の PR との順番は人が決める）
- **範囲**: 「Issue の完了条件」は、依存の更新の観点に読み替える。依存の更新が持ち込んだ問題は、観点に挙げていないものでも「この差分で入った」とする。更新の前から main にある問題は、上と同じく起票か記録にする
- **人の承認とマージ**: 止める指摘で未解決のものが 0 になったら、審査のまとめ（更新するパッケージと版、確かめたこと、記録だけにしたもの）を添えて、マージしてよいかを人に聞く。承認されたら 4 の 1〜3 を行う。4 の 4 は、`git switch main && git pull` のあと、Issue の代わりに PR が `MERGED` になったことを `gh pr view $ARGUMENTS --json state` で確かめる

## マージせずに止まる条件

次のときは、Status を In review のままにし（Dependabot の PR は PR のまま）、理由を PR コメントに書いて、人に判断を求める。

- 2 回目の審査（前の回から変えたところだけの確認）でも止める指摘が残るか、2 回目の後に push した
- reviewer と意見が割れ（由来の分け方を含む）、実行で決着をつけられない
- README の業務ルールを変える差分があり、Issue にその旨が書かれていない
- Issue の完了条件に無い差分が残っている
- Issue の完了条件を満たしていない
- Dependabot の PR で、人がマージを承認しない
- CI が赤のまま直せない

---
name: pr-merge
description: PR をエージェントレビューにかけ、CI とレビューに合格したら squash マージする。人はレビューしない運用の関門。
disable-model-invocation: true
argument-hint: <PR 番号>
---

PR #$ARGUMENTS をレビューし、合格したらマージする。

## 1. 準備

- `gh pr view $ARGUMENTS --json number,headRefOid,headRefName,baseRefName,body,isDraft` を読む。下書きなら止まる。本文の `Closes #<番号>` から Issue 番号を読む。
- `git fetch origin` のあと PR のブランチに切り替え（手元に無ければ `git switch --no-track -c <headRefName> origin/<headRefName>`）、`git merge --ff-only origin/<headRefName>` で最新にする（追跡の設定に頼らない。サンドボックスの中からは `.git/config` を書き換えられないため）。レビューの対象は、このときの `headRefOid`（以下 SHA）。
- `gh pr checks $ARGUMENTS --watch` で CI（`ci`）を待つ。赤なら原因を直して push し、1 からやり直す。

## 2. レビュー

1. 差分と Issue を、PR の説明とは別にファイルへ書き出す。
   `d=$(git rev-parse --git-dir)/agent-review; mkdir -p $d; gh pr diff $ARGUMENTS > $d/pr-$ARGUMENTS.diff; gh issue view <Issue 番号> > $d/issue-<Issue 番号>.md`
2. `reviewer` サブエージェントに、この 2 つのファイルのパスと「このリポジトリの作業ツリーは PR のブランチ」であることだけを渡して審査させる。自分の説明や意図は渡さない。
3. 組み込みの `/code-review` を、この PR を対象に既定の深さで実行する。
4. 両方の指摘を 1 つの PR コメントにまとめる（`gh pr comment $ARGUMENTS --body-file …`）。指摘ごとに、対応（直す／直さない）を書く。確度が低い指摘も省かない。

## 3. 修正と再審査

- 直す指摘は直し、`npm test` を通して push する。新しいコミットで 1 からやり直す。
- 直さない指摘には、実行で示した根拠（コマンドと出力）を PR コメントに書く。言い分だけで退けない。

## 4. 合格の記録とマージ

未解決の指摘が 0 になったら:

1. PR の最新コミットが、レビューした SHA と同じことを確かめる（`gh pr view $ARGUMENTS --json headRefOid`）。違えば 1 からやり直す。
2. 合格をそのコミットに記録する:
   `gh api repos/chero0603/member-auth/statuses/<SHA> -f state=success -f context=agent-review -f description="reviewer と /code-review の指摘を解消"`
3. `gh pr merge $ARGUMENTS --squash --delete-branch --match-head-commit <SHA>` を、ほかのコマンドとつなげずに単独で実行する（マージの関門のフックが、最新コミットの `ci` と `agent-review` を確かめる。ほかの形は止められる）
4. `git switch main && git pull`。Issue が閉じ、Status が Done になったことを `node scripts/project-status.mjs <Issue 番号>` で確かめる。

## マージせずに止まる条件

次のときは、Status を In review のままにし、理由を PR コメントに書いて、人に判断を求める。

- 3 往復しても指摘が解消しない
- reviewer と意見が割れ、実行で決着をつけられない
- README の業務ルールを変える差分があり、Issue にその旨が書かれていない
- Issue の完了条件に無い差分が残っている
- CI が赤のまま直せない

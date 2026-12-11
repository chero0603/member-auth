---
name: issue-start
description: Status が Todo の Issue に着手する。担当者を付け、ブランチを作り、Status を In progress にする。
disable-model-invocation: true
argument-hint: <Issue 番号>
---

Issue #$ARGUMENTS に着手する。

1. `node scripts/project-status.mjs $ARGUMENTS` で状態を見る。次のどれかなら、着手せずに理由を伝えて止まる。
   - Status が Todo でない（Todo に動かすのは人で、それが着手の承認になる）
   - 未解決の blocked by がある
   - Issue が閉じている
2. `gh issue view $ARGUMENTS` で本文を読む。「完了条件」か「範囲外」が空なら、着手せずに何を決めてほしいかを聞く。
3. 作業ツリーに未コミットの変更があれば、止まって扱いを聞く。
4. 担当者を付ける: `gh issue edit $ARGUMENTS --add-assignee @me`
5. ブランチを作る。名前は `<種類>/<番号>-<英小文字とハイフンの短い名前>`。種類は Issue type で決める（Bug → `fix`、Feature → `feat`、Task → `chore`）。
   `git fetch origin && git switch --no-track -c <ブランチ名> origin/main`
   （`--no-track` を付ける。Claude Code のサンドボックスの中からは `.git/config` を書き換えられず、追跡の設定を書くと失敗するため。push や pull では remote とブランチを明示する）
6. `node scripts/project-status.mjs $ARGUMENTS "In progress"`
7. 完了条件と範囲外を箇条書きで復唱し、実装を始める。完了条件に無いことはしない。範囲外で見つけた問題は直さず、背景・完了条件・範囲外・確認方法の見出しで本文を書いて `gh issue create --type <Task|Bug|Feature> --project member-auth` で起票し、報告する。

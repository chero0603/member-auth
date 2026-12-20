---
name: issue-loop
description: 着手できる Todo の Issue を、1 件ずつ（--parallel で対応する CLI なら並列に）マージまで進める（人が打ったときだけ）。
disable-model-invocation: true
argument-hint: "[--parallel] [--orca] [Issue 番号 ...]"
---

対象は着手できる Issue（$ARGUMENTS に番号があれば、その番号だけ。下のコマンドに `--only <番号,…>` を足す）。

1. `/issue-run` の手順 1 のとおり、既定ブランチの CI を確かめる。未コミットの変更があれば止まる
2. `--parallel` があり、作業者を worktree ごとに裏で動かせる CLI（Claude Code か Orca）なら、`parallel.md` の手順で行う。ほかでは、そう伝えて逐次で続ける
3. 次の番号を `node kit/project-status.mjs --ready --next --assigned "<一度任せた番号,…>"` で取る（止まって Todo のままのものも除く）。「任せられる Issue はありません。」なら 5 へ
4. その Issue を自分で `.agents/skills/issue-run/SKILL.md` の 1〜8 のとおり進める（関門も同じ）。マージしたら 3 へ。既定ブランチの CI が落ちていたら 5 へ。ほかで止まったら、理由（人に聞くことは問いと推奨案）を記録し、変更を `git stash push -u -m issue-<番号>` で退け、`git switch --detach origin/<既定>` して 3 へ
5. マージした PR、止まった Issue と理由、本番へのデプロイが要るか（すべてのマージの後に 1 回、`node kit/deploy-pending.mjs` の出力）をまとめ、`/issue-run` の 9 を行う（explain-changes は、マージした分をまとめて 1 回）

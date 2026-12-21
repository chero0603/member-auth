---
name: issue-run
description: Todo の Issue に着手し、完了条件ごとのテストと実装、PR、審査、マージまでを人を待たずに進める。
disable-model-invocation: true
argument-hint: <Issue 番号>
---

対象は Issue #$ARGUMENTS（呼び出し元で決めた `<番号>`）。人を待つのは、AGENTS.md の人の判断が要る点と、止まる条件（ここと `.agents/skills/pr-merge/SKILL.md`）に当たったときだけ。

1. `node kit/default-branch.mjs` で <既定> を取得（失敗時は停止）。`gh run list --workflow ci --branch <既定> --limit 1 --json conclusion --jq '.[0].conclusion'` が `failure` なら、AGENTS.md の手順で Priority high で起票し、番号を人に伝えて止まる（その Issue を人が Todo にしてから直す）。`node kit/mutation-watch.mjs` が 0 なら、出た理由を同じく起票して続ける。`node kit/project-status.mjs <番号>` で状態を見る。Status が Todo でない、未解決の blocked by がある、閉じている、のどれかなら止まる。ただし In progress・In review で、この Issue のブランチか PR があれば続きから行う（未コミットの変更が無いことを確かめて `git switch <ブランチ>` し、2 を行ってから、PR があれば 7、無ければ 4 から）
2. `gh issue view <番号>` と `gh issue view <番号> --json comments --jq '.comments[]|select(.authorAssociation|IN("OWNER","MEMBER","COLLABORATOR"))|.body,"--"'`（リポジトリに書き込める人のコメントだけ）を読む（承認済みの計画・設計・完了条件を引き継ぐ）。完了条件か範囲外が空なら止まる
3. 未コミットの変更があれば止まる。`gh issue edit <番号> --add-assignee @me` のあと、ブランチ `<種類>/<番号>-<英小文字とハイフン>`（種類は Bug → `fix`、Feature → `feat`、Task → `chore`）を `node kit/start-branch.mjs <ブランチ>` で作り、`node kit/project-status.mjs <番号> "In progress"`
4. 完了条件の 1 項目ごとに、先にテストを書いて失敗を確かめ、それから実装する（テストにできない項目は、Issue に書いた確かめ方を実行する）。完了条件に無いことはしない。範囲外で見つけた問題は AGENTS.md の手順で扱う
5. 画面の見た目を変えたら、画面写真を撮って見る。e2e を含む確かめは、PR を作ったあとに `/pr-merge` で行う
6. `git push -u origin HEAD`。本文を `.github/pull_request_template.md` の見出しで書き（1 行目は `Closes #<番号>`、自分で決めたことは Decisions に、最後の行は `🤖 Generated with [Claude Code](https://claude.com/claude-code)`）、`gh pr create --base <既定> --title "<日本語の 1 文>" --body-file <ファイル> --assignee @me` のあと、`node kit/project-status.mjs <番号> "In review"`
7. `.agents/skills/pr-merge/SKILL.md` を読み、その手順で審査とマージを行う
8. マージした PR とその Decisions、起票した Issue、本番へのデプロイが要るか（7 の出力）を伝える
9. `.agents/skills/` に explain-changes/SKILL.md、process-review/SKILL.md があれば、この順に読んで行う

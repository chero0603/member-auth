---
name: pr-open
description: 今のブランチの作業から PR を出し、Issue の Status を In review にする。
disable-model-invocation: true
---

1. 今のブランチが `main` なら止まる。ブランチ名から Issue 番号を読む（`<種類>/<番号>-…`）。
2. `npm test` を実行し、通らなければ直す。通らないまま PR を出さない。
3. 変えた振る舞いを `verify-member-auth` スキルで実際に動かし、実行したコマンドと出力を控える。
4. `git push -u origin HEAD`
5. `.github/pull_request_template.md` の見出しに沿って本文を書き、`gh pr create --base main --title "<変更を表す日本語の 1 文>" --body-file <本文のファイル> --assignee @me` で PR を作る。
   - 1 行目は `Closes #<Issue 番号>`
   - Why: Issue の背景を 1〜3 文で
   - What changed: 振る舞いや仕組みの単位で
   - Scope: やらなかったこと、範囲外として起票した Issue（high 以上）、起票せずに記録だけにした問題（middle・low と、確かめられなかった疑いを 1 行ずつ。疑いには Priority の案と足りなかった情報を添える。CLAUDE.md「範囲外で見つけた問題」）
   - Verification: 手順 2 と 3 のコマンドと出力（抜粋）。バグ修正なら、直す前に再現テストが失敗した出力も
   - 最後の行: `🤖 Generated with [Claude Code](https://claude.com/claude-code)`
6. `node scripts/project-status.mjs <Issue 番号> "In review"`
7. PR の URL を伝え、続けて `/pr-merge <PR 番号>` でレビューとマージを行えることを伝える。

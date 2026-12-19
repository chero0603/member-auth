---
name: issue-loop
description: 着手できる Todo の Issue を、worktree ごとの作業者に任せて並列に進め、マージまで見届ける（人が打ったときだけ。Claude Code 専用）。
disable-model-invocation: true
argument-hint: "[--orca] [Issue 番号 ...]"
---

対象は `node kit/project-status.mjs --ready` が出す Issue（$ARGUMENTS に番号があれば、そのうちのその番号だけ）。作業中は 3 本まで。自分（起動役）は実装も審査もしない。

1. `/issue-run` の手順 1 のとおり、main の CI を確かめる
2. 対象を上から、作業中が 3 本になるまで作業者に任せる。指示は「`.agents/skills/issue-run/SKILL.md` を読み、Issue #<番号> を手順 8 まで進める。最初に `node kit/worktree-setup.mjs`。一時ファイルの名前には Issue 番号を付ける（置き場所はほかの作業者と共有する）。人の判断が要る点（依存のファイルの編集を含む）は、決めずに問いと推奨案を起動役に返す」
   - 既定: Agent に `isolation: "worktree"` と `run_in_background: true` を付ける。問いは、止まって返させる
   - `--orca` で、Orca があるとき（`$ORCA_CLI_COMMAND` がある。無ければ既定にする）: `orca orchestration worker-start --environment local --worktree new-child --base-branch origin/main --name issue-<番号> --agent claude --spec-file <指示のファイル>`（手順は `orca skills get orchestration`）。問いは `orca orchestration ask` で受ける
3. 問いは、Issue・コメント・文書から答えられるものだけ答えて続けさせる（既定は SendMessage、Orca は `orca orchestration reply`）。ほかはまとめて人に聞く。依存のファイルは、人の承認を得てから自分が作業者の worktree で Edit する
4. 作業者が終わるたびに、その worktree を `git worktree remove` で片付け（Orca は `orca orchestration worker-release` のあと `orca worktree rm`）、対象を取り直して 2 に戻る。一度任せた番号は、作業中・止まったものとも除く（Status がまだ Todo のことがある）
5. 対象も作業中のものも無くなったら、マージした PR、止まった Issue と理由、本番へのデプロイが要るか（すべてのマージの後に 1 回、`node kit/deploy-pending.mjs` の出力）をまとめ、`/issue-run` の 9 を行う（explain-changes は、マージした分をまとめて 1 回）

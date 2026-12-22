/issue-loop の並列の手順。起動役は実装も審査もしない。

1. `node kit/project-status.mjs --ready --next --parallel --assigned "<一度任せた番号,…>" --running "<作業中の番号,…>"` が出した Issue を作業者に任せる（3 本まで）。指示は「`.agents/skills/issue-run/SKILL.md` を読み、Issue #<番号> を手順 8 まで進める。最初に `node kit/worktree-setup.mjs`。一時ファイルの名前には Issue 番号を付ける（置き場所はほかの作業者と共有する）。人の判断が要る点（依存のファイルの編集を含む）は、決めずに問いと推奨案を起動役に返す」
   - 既定: Agent に `isolation: "worktree"`、あれば `run_in_background: true` を付ける。問いは、止まって返させる
   - `--orca` で、Orca があるとき（`$ORCA_CLI_COMMAND` がある。無ければ既定にする）: `orca orchestration worker-start --environment local --worktree new-child --base-branch origin/<既定> --name issue-<番号> --agent claude --spec-file <指示のファイル>`（手順は `orca skills get orchestration`）。問いは `orca orchestration ask` で受ける
2. 問いは、Issue・コメント・文書から答えられるものだけ答えて続けさせる（既定は SendMessage、Orca は `orca orchestration reply`）。ほかは人にまとめて聞く。依存のファイルは、人の承認後に自分が作業者の worktree で Edit する
3. 作業者が終わるたび、その worktree を `git worktree remove` で片付け（Orca は `orca orchestration worker-release` のあと `orca worktree rm`）、止まったものは理由を記録し 1 へ。1 が「任せられる Issue はありません。」を出し、作業中も無ければ、`SKILL.md` の 5 へ

---
name: issue-new
description: 人の要望から、完了条件を AI が確かめられる形の Issue を人と一緒に作る（要件定義）。承認されたら Todo にして /issue-run の手順で続ける。
disable-model-invocation: true
argument-hint: <やりたいこと>
---

要望: $ARGUMENTS

人が決めるのは要件（何を、なぜ、どこまで、どう確かめるか）。実装の方法は人に聞かずに決める。

1. 関わるコード、業務ルール（`kit.config.json` の `docs.rules` の文書）、重複する Issue（`gh issue list --state open --search "<語>"`）を調べる。重複があれば番号を伝えて止まる。今の振る舞いが分からなければ、`CLAUDE.md` の画面の動かし方で動かして確かめる
2. 種類（Bug・Feature・Task）を決め、`.github/ISSUE_TEMPLATE/` の同じ種類のファイルの `label` を見出しにして下書きする
3. 完了条件の 1 項目ごとに、それを確かめるテスト（`test/` の単体テストか `e2e/` の step）を書き添える。テストにできない項目には、確かめるコマンドと期待する出力を書く。業務ルールを変えるなら、その文書の変える箇所も書く。1 つの PR で終わらない大きさなら、PR ごとの sub-issue に分ける
4. 人の判断が要る点（業務ルール、会員に見える振る舞い、範囲の線引き、費用や外部サービス）だけを、推奨案を添えて AskUserQuestion で 1 回にまとめて聞く
5. 下書きの全文を見せ、AskUserQuestion で「承認して着手」「直す」「起票だけ」を聞く。同じ質問で、Priority の案（`docs.devProcess` の文書の「Issue の優先度」の表の 4 段階から、「当てはまるもの」と「いつ直すか」で選ぶ）を添えて Priority も聞く。sub-issue に分けたときは、親と sub-issue のそれぞれに案を添える。「直す」なら 3 に戻る
6. `gh issue create --type <種類> --title "<日本語の 1 文>" --body-file <ファイル>` で起票し、`node kit/project-status.mjs <番号> <Priority>` で Project に入れて、人が決めた Priority を付ける（sub-issue に分けたときは親と sub-issue のそれぞれ）。同じファイルを大きく変える Todo・In progress の Issue があれば、blocked by でつなぐ。付けられなければ、番号と付けられなかったことを人に伝えて止まる。「起票だけ」なら、Backlog のまま番号を伝えて終える
7. 承認されたら `gh issue comment <番号> --body "要件を承認（<日付>、会話で確認）"` と `node kit/project-status.mjs <番号> Todo` を実行し、`.claude/skills/issue-run/SKILL.md` を読んで、その手順で続ける

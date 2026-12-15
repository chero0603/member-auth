# このリポジトリでのAI開発

- CLAUDE.md の業務ルールと権限の範囲を守る。本番操作、直接の main 更新、フックの無効化、合格記録の手書きは禁止。
- 作業は Issue ごとのブランチで行い、コミット前に `npm run check:fast` を通す。PR は .github/pull_request_template.md を使い、Closes と Decisions を記載する。
- マージは .claude/skills/pr-merge/SKILL.md の順で行う。審査入力を作成して別のレビュアーに依頼し、正しさと必要なセキュリティ審査も行う。自己承認しない。合格時だけ審査入力で示された判定行を審査結果の PR コメント末尾に付ける。審査を実施できない場合は止める。
- `npm run verify`、審査合格後の `node kit/review-record.mjs <PR>`、PR の ci を同じコミットで通す。変更後は再検証・再審査する。
- マージにはフックの有無を問わず `node kit/merge.mjs <PR> <審査した40桁のSHA>` だけを使う。直接の gh・API・MCP マージは禁止。失敗した場合は原因を直し、別経路で進めない。
- マージ後は pr-merge の「4. マージ」の 3・4 の順で、`node kit/finish-branch.mjs <PR>` とマージのコミットの ci・audit の成功まで確認する。失敗時は完了扱いにしない。
- 守りが強制できる範囲と、GitHub の画面や本番の権限で直接操作したときの限界は docs/dev-process.md の「`main` を守っているものと、その限界」にある。

---
name: process-review
description: 開発環境の数字と審査の指摘から、規則を構造に移すか消す案を人に選んでもらう振り返り。
disable-model-invocation: true
---

ほかのスキルから読んだら、`node kit/project.mjs --review-due` が 0 のときだけ行う。

1. `--review-due` の出力にあるコマンドで数字を出す
2. `gh pr list --state merged --limit 30 --json number,comments` で直近の PR の審査のコメントを読み、2 回以上繰り返した指摘を拾う
3. それぞれに「構造（型・lint・テスト・フック）に移す」「文書から消す」「何もしない」の案と根拠の PR を添え、最大 3 件を選択肢で人に見せる。文書を足す案は削る箇所も示し、差し引きで 0 字以下にする。起票する案の Priority も聞く。書き出した先では、`kit.config.json` の `omit` と独自のフック・スクリプトのうち、標準機能や既存の検査に移せるものも案にする
4. 人が選んだ案だけを AGENTS.md の手順で起票する
5. 数字（出たまま）、案と人の選択、起票した番号を、`## 振り返り（<日付>、/process-review）` で始まるファイルにまとめ、`node kit/project.mjs --status-update <ファイル>` で投稿する

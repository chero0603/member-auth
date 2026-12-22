---
name: pr-merge
description: PR を、書いた側とは別の審査役と、正しさ・セキュリティの審査にかけ、手元の確かめ（node kit/verify.mjs）と審査に合格したら squash マージする。
disable-model-invocation: true
argument-hint: <PR 番号>
---

対象は PR #$ARGUMENTS（ほかのスキルから読んだときは、その PR）。以下 `<PR>`。

## 1. 準備

<既定> は `node kit/default-branch.mjs` の出力。失敗時は停止。

1. `gh pr view <PR> --json headRefOid,isDraft,author,body` を読む。下書きなら止まる。作成者が `app/dependabot` なら、下の「Dependabot の PR」も読む
2. `gh pr checkout <PR>` で PR のブランチを最新にする。審査するのは今の `headRefOid`（以下 SHA）

## 2. 審査

1 の CLI 別の指示で各役を別文脈・読み取り専用で起動する。審査不能・根拠不足なら止まる。

1. `node kit/review-input.mjs <PR>` を裏で実行し、終わるまでほかを動かさない
2. `node kit/verify.mjs` を裏で実行し、下の審査と並べる（Dependabot の PR は審査の後。下）。1 か 2 が止まったら出た指示に従う
3. 1 で出たパスだけを `reviewer` に渡す。自分の説明や PR の本文は渡さない
4. `kit.config.json` の `codeReview` があれば、そのコマンドに 1 のパスを付けて裏で実行する。無いか 3 で終わったら（理由を 8 に書く）`docs/dev-process.md` の「審査の動かし方」の代わりで行う
5. 1 が `セキュリティの審査: 要る` と出したら、`pr-<PR>.diff` と作業ツリー（`git rev-parse --show-toplevel`）のパスだけを `security-reviewer` に渡す。返ったパスか数が 1 と違えば止まる
6. `reviewer` の止める指摘は、すべて止める（書いた側が判定を絞らない）。4・5 の指摘は、この差分が持ち込んだ、実際の不具合・脆弱性・秘密や個人情報の漏れ・業務ルール違反・完了条件の未達（確かめるテストが無いことを含む）だけを止める。迷うものは止める。それ以外の指摘は扱わない
7. 以前からの問題とするときは、`git show origin/<既定>:<ファイル>` で同じ振る舞いを示す。示せなければ止める指摘にする。以前からの問題は直さず、AGENTS.md の手順で扱う
8. 止める指摘と以前からの問題を、見出しが `## 審査の結果（1 回目）` の 1 つの PR コメントにまとめる（`gh pr comment <PR> --body-file <ファイル>`。2 回目も同じ）。合格時は、全体を「審査の動かし方」の形式にし（ほかの文があると合格を記録できない）、環境・各役の判定と根拠行と 1 の判定行を末尾に付ける

止める指摘が無く、`node kit/verify.mjs` も通ったら 4 へ。

## 3. 修正と 2 回目

1. 止める指摘と `node kit/verify.mjs` の失敗を 1 回のコミットで直す（直さない指摘は根拠のコマンドと出力を PR コメントに書く）。push する
2. 前の回に止めた指摘を、審査が書いた本文のまま（直さなかったものは根拠も。無ければ「なし」と）、作業ツリーの外の `pr-<PR>-blocking.md` に書く
3. `node kit/review-input.mjs <PR> <前の SHA> <2 のファイル>` で入力を更新し、2 の 2〜8 を繰り返す。見る範囲は各役の定義に従う

## 4. マージ

1. `node kit/review-record.mjs <PR>`
2. PR の ci が通ったら `node kit/merge.mjs <PR> <SHA>` でマージする。既定ブランチが進んでいたら、取り込んで push し、`node kit/review-record.mjs <PR> --carry <前の SHA>` と `node kit/verify.mjs` だけをやり直す（引き継げなければ 3 へ）
3. `node kit/finish-branch.mjs <PR> && node kit/deploy-check.mjs --after-merge <PR> <SHA>` の終了を待つ。失敗時は指示に従う
4. `node kit/project-status.mjs <Issue 番号>` で Done を確かめ、3 の既定ブランチの ci・audit とデプロイ要否を報告する。失敗・未確認・枠切れは未完了

## Dependabot の PR

- コミットがすべて `dependabot[bot]` でなければ止まる（`gh pr view <PR> --json commits --jq '.commits[].authors[].login'`）
- チェックアウトは `gh pr checkout --force <PR>`。`git fetch origin <既定> && git merge-base --is-ancestor origin/<既定> HEAD` が失敗する（既定ブランチより古い）なら、`@dependabot rebase` とコメントして止まる（作り直されたらやり直す）
- Dependabot のブランチには push しない。止める指摘があれば、理由を PR コメントに書いて止まる
- 止める指摘が 0 件のとき、次のどれかに当たれば審査のまとめを添えて人の承認を求める: メジャー版（0.x はマイナー版）の更新、インストール時のスクリプトを許したパッケージの版の変更、インストール時のスクリプトを持つパッケージの追加（見分け方は依存の更新の観点）
- `node kit/verify.mjs` は、止める指摘が 0 件で、要る承認を得てから行う（新しい依存のコードが手元で動くため）。通ったらマージする
- 最後は Issue の代わりに `gh pr view <PR> --json state` が `MERGED` か確かめる

## 止まる

Status は In review のまま、理由を PR コメントに書いて人に判断を求める。

- 2 回目でも止める指摘が残る、または 2 回目の後に差分を変えた
- 審査役と意見が割れ、実行で決着がつかない
- 完了条件に無い差分や、Issue が求めていない業務ルールの変更がある
- `node kit/verify.mjs` が失敗したまま直せない

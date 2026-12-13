---
name: pr-merge
description: PR を、書いた側とは別の審査役と /code-review・/security-review で審査し、手元の確かめ（npm run verify）と審査に合格したら squash マージする。人がコードをレビューしない運用の関門。
disable-model-invocation: true
argument-hint: <PR 番号>
---

対象は PR #$ARGUMENTS（ほかのスキルから読んだときは、その PR）。以下 `<PR>`。CI は PR では動かないので待たない。

## 1. 準備

1. `gh pr view <PR> --json headRefOid,isDraft,author,body` を読む。下書きなら止まる。作成者が `app/dependabot` なら、下の「Dependabot の PR」も読む
2. `gh pr checkout <PR>` で PR のブランチを最新にする。審査するのは今の `headRefOid`（以下 SHA）

## 2. 審査

1. `npm run verify`（e2e を含む。合格を `local-test` に記録する）を裏で実行し、下の審査と同時に進める。止まったら出た指示に従う。Dependabot の PR では審査の後に行う（下の「Dependabot の PR」）
2. `node scripts/review-input.mjs <PR>` を実行し、出たパスだけを `reviewer` サブエージェントに渡す。自分の説明や PR の本文は渡さない
3. `/code-review medium <PR>` を実行する（深さは省かない）
4. `src`・`migrations`・`wrangler.jsonc`・ガードのファイル（`docs/dev-process.md`「ガードの目的」）を変えた PR では、`/security-review` も実行する
5. `reviewer` の止める指摘は、すべて止める（書いた側が判定を絞らない）。`/code-review`・`/security-review` の指摘は、この差分が持ち込んだ、実際の不具合・脆弱性・秘密や個人情報の漏れ・業務ルール違反・完了条件の未達（確かめるテストが無いことを含む）だけを止める。迷うものは止める。それ以外の指摘は扱わない
6. 以前からの問題とするときは、`git show origin/main:<ファイル>` で同じ振る舞いを示す。示せなければ止める指摘にする。以前からの問題は直さず、CLAUDE.md の手順で扱う
7. 止める指摘と以前からの問題を、1 つの PR コメントにまとめる（`gh pr comment <PR> --body-file <ファイル>`）

止める指摘が無く、`npm run verify` も通ったら 4 へ。

## 3. 修正と 2 回目

1. 止める指摘と `npm run verify` の失敗を 1 回のコミットで直す（直さない指摘は根拠のコマンドと出力を PR コメントに書く）。push して新しい SHA にする
2. 前の回に止めた指摘を、審査が書いた本文のまま（直さなかったものは根拠も。無ければ「なし」と）、`git rev-parse --git-dir` の下の `agent-review/pr-<PR>-blocking.md` に書く
3. `npm run verify` を裏で実行し、同時に `node scripts/review-input.mjs <PR> <前の SHA>` の出力だけを `reviewer` に渡す。2 回目は変えたところだけを見る（`/code-review` はしない）。main を取り込んだときは、2 の全体をやり直す

## 4. マージ

1. `gh pr view <PR> --json headRefOid` が審査した SHA と同じことを確かめる（違えば 3 へ。2 回目の後なら止まる）
2. `gh api repos/chero0603/member-auth/statuses/<SHA> -f state=success -f context=agent-review -f description="審査の止める指摘を解消"`
3. `gh pr merge <PR> --squash --delete-branch --match-head-commit <SHA>` を、ほかのコマンドとつなげずに実行する（関門が合否と main を確かめる。main が進んでいたら取り込んで 3 へ）
4. `git switch main && git pull` のあと、Issue が Done になったことを `node scripts/project-status.mjs <Issue 番号>` で確かめる

## Dependabot の PR

- コミットがすべて `dependabot[bot]` でなければ止まる（`gh pr view <PR> --json commits --jq '.commits[].authors[].login'`）
- チェックアウトは `gh pr checkout --force <PR>`。`git fetch origin main && git merge-base --is-ancestor origin/main HEAD` が失敗する（main より古い）なら、`@dependabot rebase` とコメントして止まる（作り直されたらやり直す）
- Dependabot のブランチには push しない。止める指摘があれば、理由を PR コメントに書いて止まる
- 止める指摘が 0 件のとき、次のどれかに当たれば審査のまとめを添えて人の承認を求める: メジャー版（0.x はマイナー版）の更新、`package.json` の `allowScripts` に載ったパッケージの版の変更、インストール時のスクリプト（`package-lock.json` の `hasInstallScript`）を持つパッケージの追加
- `npm run verify` は、止める指摘が 0 件で、要る承認を得てから行う（新しい依存のコードが手元で動くため）。通ったらマージする
- 最後は Issue の代わりに `gh pr view <PR> --json state` が `MERGED` か確かめる

## 止まる

Status は In review のまま、理由を PR コメントに書いて人に判断を求める。

- 2 回目でも止める指摘が残る、または 2 回目の後に push した
- 審査役と意見が割れ、実行で決着がつかない
- 完了条件に無い差分や、Issue が求めていない業務ルールの変更がある
- `npm run verify` が失敗したまま直せない

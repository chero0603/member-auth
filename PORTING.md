# ほかのプロジェクトの開発環境を、このリポジトリをもとに整える

「この開発環境をもとに整えて」「ブラッシュアップして」のような依頼は、この手順で行います。移植先の言語（PHP・Python・Rust・Shell など）によらず、kit の中核を `kit/export.mjs` で書き出します（Node.js は kit の道具を動かすためだけに使い、移植先の依存には足しません。移植先の検査は `kit.config.json` の `commands` に書きます）。手で写すと `--diff`・`--update`・`node kit/doctor.mjs` で比べられず、更新で整理が戻ります。やり方によらず、最初の応答は調査と計画だけにし、人が承認するまで移植先を変えません（5）。

このリポジトリ（移植元）の開発の仕組みを、ほかのプロジェクト（移植先）へ写し、更新し、移植先にもともとある AI 開発環境との重なりを整理する手順です（#127、#329、#330）。移植先で動く AI エージェントが、依頼にある移植元のパスの直下で見つけて読みます（`README.md` と `AGENTS.md` からも辿れます）。人が行うときも同じ手順です。どの CLI でも、シェル・git・Node.js だけで行います（特定の CLI の機能やスキルに頼りません）。この文書は書き出しません。

下の `<移植元>` は依頼にある移植元のパス、`<移植先>` は移植先のリポジトリの直下、`<kit>` は 2 で取り出す一時の複製です。

## 守ること

- 移植元を変えない。移植元は git を通して読み（`git -C <移植元> …` と `<kit>`）、作業中のブランチ・未コミットの変更・git が管理していないファイル（秘密の値の置き場所を含む）を使わない
- 実際の秘密の値を読まない（秘密の値のファイル、トークンを書いた設定、CLI の資格情報）。設定を調べるときは、パスと項目の名前だけを出し、値を出さない
- 人が計画を承認するまで、移植先も変えない（ブランチを作る・ファイルを書くのも承認の後。読み取りと、`--diff`・`node kit/doctor.mjs` のような読み取りだけの実行と、一時の複製での試しに限る。移植先の一時の複製は `mktemp -d` の場所へ `git clone` で作る。`git worktree add` は移植先のリポジトリに作業ツリーを足すので使わない）。Git の設定（`core.hooksPath` など）は、承認の後も人が変える
- 依存を足さない・上げない（依存の定義のファイルを変えない）。移植元のアプリに固有のもの（業務ルール、本番の設定、このリポジトリの名前）を持ち込まない。使うのは、移植先の既存の検査と、要るプリセットのキットだけ
- 移植先の業務ルール・権限・必須の検査を残す。代わりが働くことを確かめられない保護は残す
- ぶつかったところと、新しい権限の判断（足す規則・外す規則）は、黙って決めずに人に聞く

## 1. 前提を確かめる（読み取りだけ）

| 前提 | 確かめ方 | 足りないとき（理由と、頼む準備） |
| --- | --- | --- |
| 移植元を読める | `git -C <移植元> rev-parse --show-toplevel` | 移植元を読む許可が要る。CLI の読み取りの許可か、作業の場所への追加を人に頼む |
| git と Node.js（移植元の `.nvmrc` の版以上） | `git --version`、`node --version` | kit は Node.js の標準のモジュールで動く。入れてもらう（移植先の依存には足さない） |
| 移植元の既定ブランチの取得済みの参照 | `git -C <移植元> symbolic-ref -q refs/remotes/origin/HEAD` | マージ済みの版を決められない。移植元で `git remote set-head origin -a` を人に頼む（移植元を変えるので自分では行わない） |
| 移植先が git のリポジトリの直下で、未コミットの変更が無い | `git rev-parse --show-prefix` と `git status --porcelain` が空 | 変更を git で比べ、戻せるようにするため。人に片付けてもらう |

足りなければ、何が足りないか・なぜ要るか・どう用意するかを伝えて止まります。

## 2. 移植元の版を取り出す

既定ブランチにマージ済みの版を一時の場所に複製し、以降はそれだけを使います（移植元の作業中の変更を混ぜない。移植元は変えない）。

```sh
src=<移植元>
ref=$(git -C "$src" symbolic-ref -q refs/remotes/origin/HEAD)
sha=$(git -C "$src" rev-parse --verify "$ref^{commit}")
kit=$(mktemp -d)
git clone -q --no-checkout "$src" "$kit"
git -C "$kit" fetch -q origin "$ref"
git -C "$kit" -c advice.detachedHead=false checkout -q "$sha"
```

`$kit` が `<kit>` です。続きは `<kit>/PORTING.md`（この文書のマージ済みの版）に従い、書き出しは `node <kit>/kit/export.mjs` で行います。報告と計画には、移植元のパスと `$sha` を書きます。終わったら `<kit>` を消します。

## 3. 初回・再実行・版の更新を見分ける

移植先の `.kit-version`（1 行目が写した元のコミット、2 行目が選んだプリセット）で見分けます。

| `.kit-version` | 場合 | すること |
| --- | --- | --- |
| 無い | 初回の導入 | 4・5・6 |
| 1 行目のコミットが `$sha` | 再実行 | `node <kit>/kit/export.mjs <移植先> --diff`。違い・足りない規則が無く、前の導入の後に移植先に増えた重なりも無ければ、何も変えずに「今の版で導入済み」と報告して終える。あれば 4 から |
| ほかのコミット | 版の更新 | 4・5・7 |

再実行では、前に承認した判断（`omit` に書いたもの、残した既存のフック・設定、入れなかったプリセット）を変える案を出しません（人が見直しを頼んだときだけ。版の更新の後の見直しは 7 の 4）。どの場合も、kit に無い移植元のファイル・設定を写す案は出しません。

`--diff` と書き出しは、`--preset` を付けなければ `.kit-version` に記録したプリセットを使います。書き出した先へ別の版から書き出すと、何も書かずに止まります（版を混ぜない）。

## 4. 調べる（読み取りだけ）

移植先の次のものについて、役割と、kit と重なるところを一覧にします（値は出さない）。

- 指示: AGENTS.md、CLAUDE.md、Copilot の指示（.github/copilot-instructions.md など）、ほかの CLI の指示のファイル
- スキル・コマンド: .agents/skills、.claude/commands、.claude/skills、.github/prompts など
- 権限: .claude/settings.json の permissions、CLI ごとの許可の設定
- フック: .claude/settings.json の hooks、.codex/hooks.json、Git のフック（`git config core.hooksPath` の先、.git/hooks、フックを管理する道具の設定）
- 検査: 言語ごとの整形・lint・型・テストのコマンド（package.json の scripts、Makefile、Cargo.toml、composer.json、pyproject.toml など）
- CI: .github/workflows などの工程

`node <kit>/kit/export.mjs <移植先> [--preset <名前>]… --diff` で、書き出すと何が入り、既存のどのファイルと違い、どの規則が足りないかを見ます（読み取りだけ）。kit で同じ役割を持つものと、重なりの解き方の基本は次のとおりです。

| 役割 | kit | 重なりの解き方 |
| --- | --- | --- |
| コミット前の検査 | `.githooks/pre-commit` が `kit.config.json` の `commands.fast` を実行 | 既存の検査のコマンドを `commands.fast` に書き、Git のフックは `.githooks/` に 1 つにまとめる（既存のフックの場所と、フックを管理する道具は消す案にする。ただし、人が `core.hooksPath` を `.githooks` に向けるまでは、今の `core.hooksPath` の先が移植先の中で git が管理する場所なら、そこの `pre-commit` を、`.githooks/pre-commit` を呼ぶだけの形にして残す。消すと、向けるまでコミット前の検査が動かない。移植先の外（ほかのリポジトリと共有するフックなど）と `.git/hooks` は変えず、向けるまでそのまま動かす。残したものを消すのは、人が向けた後）。`.githooks/` は `main` への直接 push も止めるので、`omit` で外せない |
| 終了時の検査 | `.claude/hooks/stop-check.mjs`（Claude Code と Codex の Stop フック）が `commands.fast` を実行 | 既存の終了時のフックがあれば残し、kit のものを `omit` に書く（既存の検査を外す変更は、Copilot CLI の自動承認が承認の後も断った）。既存のフックが失敗で作業を止めないとき（Claude Code は終了コード 2 で止める）は、計画にそう書く |
| 全体の検査 | `node kit/run.mjs check` が `commands.check` を実行 | CI は既存の工程のまま、同じコマンドを呼ぶ |
| 秘密の値のファイル・強制 push・確かめの迂回の拒否 | `.claude/settings.json` の deny、`.claude/hooks/private-files.mjs`・`.claude/hooks/merge-gate.mjs` | 同じ意味の既存の規則は、kit の書き方を残して既存の行を消す（kit の規則と保護のフックは `omit` で外せない） |
| 操作の事前許可 | 置かない（CLI の標準の自動承認を使う。`docs/dev-process.md` の「開発の進め方」） | 既存の allow の一覧は、標準の自動承認で足りるなら消す案にする |
| 指示 | `AGENTS.md` | ほかの指示のファイルは中身を `AGENTS.md` に移して消す（CLAUDE.md があると Claude Code が AGENTS.md を読まないので、`kit/check-docs.mjs` が止める） |

項目ごとに、標準機能や既存の検査で代わりになる根拠、残す理由、人の判断が要る点を書きます。

## 5. 計画を出して止まる

次を書いた計画を人に見せ、承認を待ちます。承認までは、移植元も移植先も変えません。

- 移植元のパスと `$sha`、場合（初回・再実行・版の更新）、選ぶプリセット（下の「書き出しの仕組み」）
- 項目ごとの維持・削除・置換・追加と、その理由。kit から外すものと、`omit` に書く値（外せない保護は、下の「書き出しの仕組み」）
- 新しい権限の判断（`--diff` の足りない規則と、足す・外す規則）と、ぶつかるファイル（`--diff` の「違う:」）
- 確かめ方（移植先の既存の検査、`node kit/run.mjs check`、`node kit/doctor.mjs`（人が向けるまでは `core.hooksPath` の設定不足だけが残る）、わざと失敗させて `.githooks/pre-commit` を直接動かし、失敗で終わること（壊したものはコミットしない）、同じ工程の検査が 1 回だけ動くこと、`--diff` に違いが無いこと）と、戻し方（作業ブランチを消す。マージした後なら `git revert`。`core.hooksPath` はリポジトリに残らないので、人が元の値に戻す。計画に今の値を書いておく）
- 判断が要る点と、推奨案

## 6. 承認の後: 導入して重なりを整理する

1. 移植先で作業ブランチを作る（移植先に決まりがあれば、それに従う）
2. `node <kit>/kit/export.mjs <移植先> [--preset <名前>]…` で書き出す（すでにあるファイルは上書きせず、一覧が出る。Git のフックの場所（`core.hooksPath`）は変えない）
3. 計画どおりに整理する。`kit.config.json` を埋め（`commands` は既存の検査のコマンド）、前のフックの場所の検査を `commands` に移し（人が向けるまでは、前の場所の `pre-commit` から `.githooks/pre-commit` を呼ぶ。4 の表）、重なる指示・フック・規則を消すか移す。kit から外したものは `kit.config.json` の `omit` に書く
4. 確かめる。5 の確かめ方をすべて行い、変更前の版と比べる（`git diff <元のブランチ>`）
5. コミットし、変えたこと・残した保護・確かめた結果・確かめられなかったことを報告する。報告では、移植先の既定ブランチに入った後に `git config core.hooksPath .githooks` を打つよう人に頼む（今の値と戻し方、向けた後に消してよいものを添える。どのブランチにも効くので、`.githooks/` の無いブランチではフックが動かなくなるため。kit のフックは `core.hooksPath` を変えるコマンドを止めるので、自分では設定しない）

## 7. 版の更新

1. 移植先で作業ブランチを作り、`node <kit>/kit/export.mjs <移植先> --update` を実行する
2. 1 で終わったら、ぶつかったファイルや足りない審査の対象を人に見せ、直し方を決めてもらう（黙って直さない）
3. 6 の 4・5 と同じく確かめて報告する
4. 移植先に `.agents/skills/process-review/SKILL.md` があればその手順で、無ければ報告の中で、`omit` と移植先の独自のフック・スクリプトのうち、CLI の標準機能や既存の検査に移せるものを案として人に出す

## 書き出しの仕組み

この開発の仕組みは、言語を問わず、ほかのプロジェクトへ写せます。持ち出すファイルは `kit/manifest.json` に書きます。中核は検査だけです（`kit/` の検査と診断と書き出し、`.claude/hooks/` と Codex のフック、コミット前の git のフック、kit 用の Node の版、権限とフックの中核 `kit/settings.core.json`）。GitHub での Issue からマージまでの流れは `github` のプリセットです（Issue と PR のテンプレート、PR と main の CI、main への push を止める git のフック、スキル `/issue-new`・`/issue-run`・`/issue-loop`・`/pr-merge` と審査役、審査とマージの関門の `kit/` のファイル、`docs/dev-process.md`。`gh` が要る）。言語ごとの設定もプリセットに分けます（今は Node.js と TypeScript の `node`。依存の入れ方、整形・lint・型の設定の基本、ミューテーションテスト）。流れに必須でないものもプリセットに分け（計測と振り返り、週 1 回の定期の起動の `upkeep`、人向けの解説の `explain`、Docker のコンテナで AI エージェントに確認なしで Issue を進めさせる無人実行の隔離環境の `sandbox`。どれも `github` が要る。`sandbox` の使い方と限界は、一緒に写す docs/sandbox.md。#310）、要るプロジェクトだけが選びます（中核を薄く保つため。2026-12-14 に決定、#178。検査だけを入れられるように GitHub の流れを分けた、#308）。プリセットに書いたファイルは、中核のディレクトリの中にあっても中核に入れません。プリセットの `requires` に書いたプリセットを一緒に選ばなければ、理由を出して止まります。プリセットの `with` に書いたファイルは、相手のプリセットも選んだときだけ写します（Dependabot の設定は `node` と `github` の両方のとき）。フック（`.claude/hooks/merge-gate.mjs`）は、直接のマージ（`gh pr merge` や API）・合格の記録の手書き・`main` への push・強制 push・フックの迂回を、どの構成でも止めます（`kit/merge.mjs` が消えても関門が外れないように）。構成で変わるのは止めた理由の文だけで、`kit/merge.mjs` が無ければ（検査だけの構成）、写していない関門を案内せず、人が行うと伝えます。どのコマンドも、移植元の版（2 の `<kit>`）で実行します。

```sh
node kit/export.mjs <コピー先> [--preset github] [--preset node]  # 書き出す（新しいプロジェクト、既存の開発環境。--preset は並べて書ける）
node kit/export.mjs <コピー先> --update                          # 書き出した先を、今の版に上げる
node kit/export.mjs <コピー先> [--preset github] --diff          # 違いを見る
```

- 書き出すと、コピー先に無いファイルだけを写し、`kit.config.json` と `AGENTS.md` のひな形、`.claude/settings.json`（`kit/settings.core.json` と、選んだプリセットの規則を足し合わせたもの。Node のプリセットは、依存の追加・更新を `permissions.ask` に入れる）、写した元のコミットと選んだプリセット（`.kit-version`）を書きます。すでにあるファイル（シンボリックリンクを含む）は上書きせず、その一覧を出します。ひな形は、中核、選んだプリセット（`kit/manifest.json` に書いた順）の順に重ねます。JSON はオブジェクトを項目ごとに合わせ、文字列の配列（`securityReviewPaths` など。それぞれが対象を足す一覧）は合わせて重なりを除き、ほかの値は後のもので置き換えます。`AGENTS.md` のような JSON でないものは、ファイルごと後のもので置き換えます（中核の `kit/agents.template.md` は検査のコマンドと規則の置き場所だけ、`github` の `kit/github/agents.template.md` は作業の流れも書いたもの）。`.claude/settings.json` がすでにあれば（既存の開発環境）、足りない規則（allow・ask・deny・フック・プラグイン）だけを足し、既存の規則と値は残します。以前に書き出した許可は移植先で足したものと区別できないため、更新時にも自動では消しません。表示・言語・プラグインの好みは配らず、`.codex/hooks.json` も規則にあるフックだけを書きます（既存の登録は残します）。リンクをたどるとコピー先の外になる場所には書きません。Issue のテンプレートの `projects` は、コピー先の `kit.config.json` の Project にします（まだひな形なら、その行を消します）。書き出した先（`.kit-version` がある）へは、同じ版からだけ書き出せます（無くなったものを写し直す）。別の版からなら、`--diff` と `--update` を案内して止まります。`--preset` を付けなければ、記録したプリセットを使います。記録と違うプリセットを付けた書き出しは止まります（`--diff` は付けたプリセットで比べます。プリセットを変えるのは `--update`）。
- 移植先が承認した計画で kit から外したものは、移植先の `kit.config.json` の `omit` に書きます（#329）。書けるのは、書き出すファイルとひな形のパスです（`/` で終わるものはディレクトリ。`.claude/hooks/` のスクリプトなら、それを呼ぶ Claude Code と Codex のフックも外れる）。書いたものは、もう一度の書き出しと `--update` で写さず、`--diff` は比べずに一覧だけを出し、`node kit/doctor.mjs` は必須にせずに、代わりが働いているかを「実機確認待ち」に挙げます。消しただけで書かなければ、足りないものとして写し直します。保護（Git のフック、直接のマージや秘密の値のファイルを止めるフック、Codex への配線、kit の道具。`kit/config.ts` の `OMIT_GUARDS`）と権限の規則は外せません。保護を書くと、書き出しと `--update` は何も書かずに止まり、`node kit/doctor.mjs` は設定不足にします。
- `--update` は、`.kit-version` に記録した版・コピー先・今の版を、ファイルごとに git の 3 方向マージ（`git merge-file`）で合わせ、`.claude/settings.json` に足りない規則を足して、`.kit-version` を今のコミットにします。プリセットは `.kit-version` の記録を使います。手元の変更は残り、ぶつかったところには `<<<<<<<` の印が付くので、そのファイルの一覧を見て直します（1 で終える）。今の版で無くなったファイルと、選んでいないプリセットに移ったファイルは、消さずに一覧を出します（古いまま残るので、一覧の案内のとおり消すか、そのプリセットを足す）。結果を確かめるのも、途中で止まったときに戻すのも、コピー先の git で行います。そのため、コピー先に未コミットの変更があるときと、書けない場所（リンクの先など）や git が管理していないファイルがあるときは、何も変えずに止まります（2026-12-14 に決定、#166）。元のリポジトリに `.kit-version` のコミットが要ります。記録した版の `kit/manifest.json` に `github` が無ければ（GitHub の流れが中核にあった版）、`github` を選んだものとして扱い、`.kit-version` に記録します（その旨を 1 行出します）。
- CI（`github`）は、Node 版を選んでも同じです。依存は `commands.ciInstall`（省略時は `commands.install`）、検査は `commands.check` と `commands.secrets`、PR の変異計測は `commands.decisions` で実行します。新規のひな形では `node kit/analyze-mutation.mjs --all` で `mutation` の対象を測ります。更新先の既存の設定には自動で追加されないので、同じコマンドか移植先の判定用の変異計測を `commands.decisions` に指定します。未設定なら CI は失敗します。すでに CI がある場合も `ci` と `decisions` のジョブ名と必須工程名を合わせます。
- コピー先では、人が次を行います: `github` を選んだときは、GitHub の Project を作り、Status（Backlog・Todo・In progress・In review・Done）と Priority（`docs/dev-process.md` の「Issue の優先度」）の欄を用意する。Project の Settings の Workflows で、組み込みのワークフロー「Item added to project」（Status を Backlog に）と「Item closed」（Status を Done に）を有効にする（gh で作った Project では無効のままで、API では有効にできない）。`kit.config.json` を埋める（書き出したときに埋める項目が出る。`project` は `github` を選んだときだけ書く）。業務ルールの文書を用意し、`AGENTS.md` のひな形を埋める。`kit.config.json` の `commands` と `mutation` が呼ぶコマンドを用意する（Node のプリセットの `mutation` が使う道具は、kit/node/mutate.mjs を見る。ほかの言語では `mutation` を書き足す）（プリセットの設定が使う道具を入れるのは、依存の追加なので人の承認が要る。Node のプリセットでは、飛ばしたテストで検査が落ちるように、単体テストの reporter に kit/node/no-skip.mjs を付ける。付け方はそのファイルの先頭）。プリセットを使わないときは、依存を入れるコマンドと依存のファイルの編集を `.claude/settings.json` の `permissions.ask` に足す。Git の `core.hooksPath` は `.githooks` を指す相対・絶対パスを使えます。
- 導入・更新後はコピー先で `node kit/doctor.mjs` と `node kit/run.mjs fast` を実行し、各 CLI の設定は標準機能で確認します。書き出したファイル・`kit.config.json`・`.claude/settings.json` の規則・`core.hooksPath`・`git` の不足（`github` を選んだときは `project`・`commands.decisions`・`gh` も）を「設定不足」、設定やフックが指すファイルが無いものを「参照切れ」として挙げ、どちらかがあれば 1 で終えます。任意の機能（変異テストなど）や AI エージェントの CLI が使えないものは「未対応」、Project の Workflows・マージの必須検査（`github` を選んだときだけ）・Codex の個人設定・`omit` で外したものの代わりなど、この診断では読めないものは「実機確認待ち」として挙げます。秘密の値を含みうる設定の値は出さず、パスと項目の名前だけを出します。
- `--diff` は、コピー先のファイルと今の中核（と選んだプリセット）の違いを、ファイルごとに出します。`.claude/settings.json` は、`kit/settings.core.json`（と選んだプリセット）の規則のうち、コピー先に無いものを出します。秘密の値（認証のトークンなど）を書くことのある `.npmrc` は、違いの行を出さずに違うことだけを知らせます（画面と AI エージェントの会話に値が入らないように）。
- 中核に、このリポジトリの名前・owner やアプリの道具の名前が混ざると、コピー先で動きません。このリポジトリの単体テスト（test/kit-export.test.ts）が、一時的なディレクトリへ書き出して止めます。中核の文書には中核のファイルのパスだけを書きます（書き出した先で `kit/check-docs.mjs` が通ることも、同じテストで確かめます）。

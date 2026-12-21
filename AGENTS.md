# member-auth

会員ログイン・マイページ基盤。Cloudflare Workers + Hono + Better Auth + D1。画面は Hono の `html` で組み立て、自前のブラウザ用 JavaScript は `src/client/*.client.js` だけ。

人への報告・質問・まとめと、Issue・PR・コミットの文は日本語で書く（コード・識別子・コマンド・引用は原文のまま）。

## 確かめるコマンド

- 開発中は `npm run check:fast`、全単体テストとカバレッジは `npm run check`
- `npm test`: `npm run check` と e2e（約 1 分）。e2e の項目は `e2e/` の `step`
- `npm run verify` は PR で `npm test` と secretlint を実行し local-test を記録する
- 単体: `node --test test/phone.test.ts`。整形を直す: `npm run format`
- 画面: `npm run dev:isolated`（URL は出力に出る。ダミーの設定で、確認コードは出力の `[mail]` の行に出る）。画面写真は Playwright で確認。止める: `npm run dev:isolated -- --stop`

`src/` を変えるときは `.claude/rules/src.md`、テストを書くときは `.claude/rules/tests.md` に従う（Claude Code と Copilot は自動で読む）。lint や型の指摘は、抑止コメントや `as` で黙らせずに原因を直す。ルールが合わないと考えても、Issue が求めていない限り変えずに止まり、理由を伝える。

## 人だけが行う操作

本番（Cloudflare）に届く操作と、実際の秘密の値（リポジトリの外の `~/.config/member-auth/dev.vars`。直下に `.dev.vars` が残っていれば、それも）を読むこと・それを使う起動（`npm run dev`、`wrangler dev`）は、`.claude/settings.json` の `deny` と共通フックで拒否している。必要になったら、何をしてほしいかを人に伝える。

依存の追加・更新（`npm install` など、`package.json`・`package-lock.json` の編集）は、その場で人の承認が要る。ほかのガードの設定とマイグレーションの追加に承認は要らないが、変えたことを PR の説明に書く（審査で見る）。ガード（lint、permissions、フック、マージの関門）は、うっかりを止める柵として置いている。柵を迂回しない。抜け道は、事故で書いてしまう形のときだけ問題として扱う。

## 誤解しやすい点

- `wrangler dev` に `--env-file` を渡すと `.dev.vars` は読まれない。`npm run dev` はこれで `~/.config/member-auth/dev.vars` を渡し、`dev:isolated` と e2e はダミーの設定を渡す
- `*.client.js` は wrangler の `rules` で文字列として取り込まれ、Worker から配信される
- `src/infra/schema.ts` は `scripts/generate-migration.mjs` から Node で直接読まれる
- 相対 import には `.ts` を付ける（Node から `src` を直接読むため）
- 業務ルールの正本は `docs/rules.md`。変えるのは、Issue にそう書かれているときだけ

## 作業の流れ

人は要件を決め、AI エージェントが実装・品質・セキュリティを担う（`docs/dev-process.md`）。手順はスキル（`.agents/skills/<名前>/SKILL.md`）にあり、人が `/<名前>`（Codex は `$<名前>`）で呼ぶ。名前で頼まれたときも、そのファイルに従う。`$ARGUMENTS` が置き換わらなければ、名前に続けて書かれたものを使う。

- 要件定義: `/issue-new <やりたいこと>`。人が承認したら、そのまま `/issue-run` の手順で続ける
- 着手からマージ: `/issue-run <Issue 番号>`。Dependabot の PR は `/pr-merge <PR 番号>`。本番へのデプロイ（本番に出るファイルは `kit.config.json` の `deployPaths`）は人が行う
- マージは、フックの有無を問わず `node kit/merge.mjs <PR 番号> <審査した 40 桁の SHA>` だけで行う。gh・API・MCP で直接マージせず、合格の記録（local-test・agent-review）を手で書かない。失敗したら原因を直す（別の経路で進めない）
- ほかのプロジェクトの開発環境をこのリポジトリをもとに整える（移植・更新）ときは、`PORTING.md` に従う
- 1 つの Issue は 1 つの PR で終える（PR の `Closes` で Issue が閉じるため）。分けたいときは、先に PR ごとの sub-issue を作る
- 人が見送りを決めた Issue は、理由をコメントして `gh issue close <番号> --reason "not planned"` で閉じ、Done を確かめる（Backlog に戻さない）
- 人の判断が要る点（運用方針・権限の範囲・秘密の扱い・ツールや依存の採否・外部サービスの設定・業務ルールの変更）は、推測せず推奨案を添えて 1 回で聞く。ほかは自分で決め、PR の Decisions に残す
- 作業中や審査で見つけた範囲外の問題は、その PR では直さず、`docs/dev-process.md`「Issue の優先度」の起票の手順で扱う（critical・high は起票、ほかは 1 行で残す）

## 規則を足すとき

毎回守らせたいことは、文書に書く前に、型・lint・テスト・フックで止められないかを考える。同じ誤りが 2 回起きたら、まずそこに入れる。文書には AI エージェントがコードから分からないことだけを、1 か所にだけ書く（ほかからは参照する）。

// npm run dev（scripts/dev.mjs）が、実際の秘密の値のファイル（リポジトリの外の ~/.config/member-auth/dev.vars）を
// 扱うときの判定。docs/setup.md「秘密の値の置き場所」

/**
 * リポジトリの直下のファイル名のうち、秘密の値が入りうるもの（.dev.vars・.dev.vars.<env>・.env・.env.<env>。見本の
 * .example は除く）。wrangler dev が --env-file なしで読むファイルで、作業ディレクトリの中のものから読めてしまうので、残さない
 */
export const secretLeftovers = (files: readonly string[]): string[] =>
  files.filter((f) => /^(\.dev\.vars|\.env)(\..+)?$/.test(f) && !f.endsWith(".example"));

/**
 * wrangler が --env-file の値を変えて Worker に渡す設定の名前。wrangler は値の $NAME・${NAME} を展開し、\$ を $ にする
 * （dotenv-expand）。以前の .dev.vars は書いたとおりに渡していたので、移した値が黙って変わらないよう知らせるために使う
 */
export const changedByExpand = (vars: Readonly<Record<string, string>>): string[] =>
  Object.entries(vars)
    .filter(([, v]) => /(?<!\\)\$(\{[^{}]+\}|[A-Za-z_])|\\\$/.test(v))
    .map(([k]) => k);

/** 環境変数 CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV が false（大文字小文字は問わない）なら、wrangler は --env-file の値を渡さない */
export const envFileIgnored = (value: string | undefined): boolean => value?.toLowerCase() === "false";

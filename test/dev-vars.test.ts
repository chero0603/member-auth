// npm run dev が実際の秘密の値のファイルを扱うときの判定（scripts/dev.mjs が src/dev-vars.ts の関数で行う）
import assert from "node:assert/strict";
import { test } from "node:test";
import { changedByExpand, envFileIgnored, secretLeftovers } from "../src/dev-vars.ts";

test("リポジトリの直下に残った、秘密の値が入りうるファイルを見つける（見本の dev.vars.example と、.example で終わる名前は除く）", () => {
  assert.deepEqual(
    secretLeftovers([
      ".dev.vars",
      ".dev.vars.staging",
      "dev.vars.example",
      ".env",
      ".env.local",
      ".env.example",
      ".envrc",
      ".editorconfig",
      "dev.vars",
      "site.env",
      "x.dev.vars",
      ".dev.varsx",
      "README.md",
    ]),
    [".dev.vars", ".dev.vars.staging", ".env", ".env.local"],
  );
  assert.deepEqual(secretLeftovers([".gitignore", "package.json"]), []);
});

test("wrangler が --env-file の値を変えて渡す設定（$NAME・${NAME} の展開と、\\$ の置き換え）の名前を返す", () => {
  assert.deepEqual(
    changedByExpand({
      NAME_ONLY: "abc$def",
      BRACED: "abc${X}",
      BRACED_LONG: "abc${XY}",
      UNDERSCORE: "x$_y",
      ESCAPED: "abc\\$def",
      DIGIT: "abc$1",
      TRAILING: "a$",
      PLAIN: "GOCSPX-abc",
      EMPTY: "",
    }),
    ["NAME_ONLY", "BRACED", "BRACED_LONG", "UNDERSCORE", "ESCAPED"],
  );
});

test("CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV が false（大文字小文字は問わない）なら、--env-file の値は渡らない", () => {
  assert.equal(envFileIgnored("false"), true);
  assert.equal(envFileIgnored("FALSE"), true);
  assert.equal(envFileIgnored("true"), false);
  assert.equal(envFileIgnored(undefined), false);
});

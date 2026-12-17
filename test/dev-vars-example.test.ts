// 設定の見本（dev.vars.example）に、Worker が受け取る環境変数（src/env.ts の Env）がすべて書かれているか。
// 環境変数を足したときに見本の直し忘れを止める。npm run dev は、無ければこの見本から ~/.config/member-auth/dev.vars を作る
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

/** src/env.ts の Env の項目。D1・R2・Images など wrangler.jsonc の binding で渡すものは、見本には書かない */
function envKeys(): string[] {
  const body = read("../src/env.ts").match(/export interface Env \{([\s\S]*?)\n\}/)?.[1] ?? "";
  const bindings = new Set([...read("../wrangler.jsonc").matchAll(/"binding":\s*"([A-Z0-9_]+)"/g)].map((m) => m[1]));
  return [...body.matchAll(/^\s+([A-Z0-9_]+)\??:/gm)].map((m) => m[1] ?? "").filter((k) => !bindings.has(k));
}

/** 見本に書かれた項目。使うときだけ書く項目や、既定の値（wrangler.jsonc の vars か、コードの既定）を使う項目は # で始まる行で書く */
function exampleKeys(): Set<string> {
  return new Set([...read("../dev.vars.example").matchAll(/^#?\s*([A-Z0-9_]+)=/gm)].map((m) => m[1] ?? ""));
}

test("src/env.ts の環境変数は、すべて見本（dev.vars.example）に書かれている", () => {
  const keys = envKeys();
  assert.ok(keys.includes("BETTER_AUTH_SECRET") && keys.length > 10, `Env の項目を読めていない: ${keys.join(", ")}`);
  const written = exampleKeys();
  assert.deepEqual(
    keys.filter((k) => !written.has(k)),
    [],
    "見本に無い環境変数がある。dev.vars.example に足す（値を書かずに既定の値を使うなら # で始まる行にする）",
  );
});

test("本番の初期設定は SMTP の 465 番で送る", () => {
  const settings = read("../wrangler.jsonc");
  assert.match(settings, /^\s*"MAIL_TRANSPORT":\s*"smtp"/m);
  assert.match(settings, /^\s*"SMTP_PORT":\s*"465"/m);
});

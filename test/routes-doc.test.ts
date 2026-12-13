// README「登録・認証の守り」のルートの表が、アプリのルート（src/features の Hono の経路）と一致するか。
// ルートを足して表に書き忘れると落ちる（表には、受け取る値・返す値・送るメール・残すログ・置く Cookie を書く）
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

const root = new URL("../", import.meta.url).pathname;

/** src/features の .ts から、ルートを「メソッド パス」の形で集める（.get・.post・.on([...]) の第 1 引数がパスのもの） */
function codeRoutes(): string[] {
  const dir = join(root, "src/features");
  const files = readdirSync(dir, { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith(".ts"));
  const routes: string[] = [];
  for (const file of files) {
    const text = readFileSync(join(dir, file), "utf8");
    for (const m of text.matchAll(/\.(get|post|on)\(\s*(?:\[([^\]]*)\],\s*)?"(\/[^"]*)"/g)) {
      const methods = m[1] === "on" ? [...(m[2] ?? "").matchAll(/"([A-Z]+)"/g)].map((x) => x[1] ?? "") : [m[1] ?? ""];
      for (const method of methods) routes.push(`${method.toUpperCase()} ${m[3] ?? ""}`);
    }
  }
  return [...new Set(routes)].sort();
}

/** README の節「登録・認証の守り」のルートの表から、1 列目の「`GET` `POST` `/path`」を「メソッド パス」の形で集める */
function docRoutes(): string[] {
  const readme = readFileSync(join(root, "README.md"), "utf8");
  const section = readme.match(/\n## 登録・認証の守り\n([\s\S]*?)(?=\n## )/)?.[1] ?? "";
  const table = section.match(/\n### ルートごとの値・メール・ログ・Cookie\n([\s\S]*?)(?=\n### |$)/)?.[1] ?? "";
  const routes: string[] = [];
  for (const line of table.split("\n")) {
    // 表の中の「|」は「\|」と書くので、エスケープしていない「|」までを 1 列目とし、戻してから読む
    const first = (line.match(/^\|((?:\\\||[^|])+)\|/)?.[1] ?? "").replace(/\\\|/g, "|");
    const tokens = [...first.matchAll(/`([^`]+)`/g)].map((m) => m[1] ?? "");
    const path = tokens.find((t) => t.startsWith("/"));
    if (!path) continue;
    for (const method of tokens.filter((t) => /^[A-Z]+$/.test(t))) routes.push(`${method} ${path}`);
  }
  return [...new Set(routes)].sort();
}

test("README「登録・認証の守り」のルートの表は、アプリのルートとちょうど一致する", () => {
  const code = codeRoutes();
  assert.ok(code.includes("POST /signup") && code.length > 40, `ルートを読めていない: ${code.join(", ")}`);
  const doc = docRoutes();
  assert.deepEqual(
    { 表に無い: code.filter((r) => !doc.includes(r)), アプリに無い: doc.filter((r) => !code.includes(r)) },
    { 表に無い: [], アプリに無い: [] },
  );
});

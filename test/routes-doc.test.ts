// docs/security.md「登録・認証の守り」の表が、アプリのルート（src/features の Hono の経路）と、/api/auth で開いている Better Auth の
// API と一致するか。ルートを足したり、Better Auth の更新で API が増えたりして、表に書き忘れると落ちる
// （表には、受け取る値・返す値・送るメール・残すログ・置く Cookie を書く）
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { passkey } from "@better-auth/passkey";
import { betterAuth } from "better-auth";
import { emailOTP } from "better-auth/plugins/email-otp";
import { z } from "zod";
import { appTables } from "../src/infra/schema.ts";
import { signUpCompletion } from "../src/infra/signup-completion.ts";

// fileURLToPath で取る（.pathname は Windows で /D:/… の形になり、つなぐと壊れる）
const root = fileURLToPath(new URL("../", import.meta.url));

/** src/features の .ts から、ルートを「メソッド パス」の形で集める（.get・.post など・.on(メソッド, パス) で、パスを文字列で書いたもの） */
function codeRoutes(): string[] {
  const dir = join(root, "src/features");
  const files = readdirSync(dir, { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith(".ts"));
  const routes: string[] = [];
  for (const file of files) {
    const text = readFileSync(join(dir, file), "utf8");
    for (const m of text.matchAll(
      /\.(get|post|put|patch|delete|all|on)\(\s*(?:(\[[^\]]*\]|"[A-Z]+")\s*,\s*)?"(\/[^"]*)"/g,
    )) {
      const methods = m[1] === "on" ? [...(m[2] ?? "").matchAll(/"([A-Z]+)"/g)].map((x) => x[1] ?? "") : [m[1] ?? ""];
      for (const method of methods) routes.push(`${method.toUpperCase()} ${m[3] ?? ""}`);
    }
  }
  return [...new Set(routes)].sort();
}

/** docs/security.md の節「登録・認証の守り」の表（見出し heading の下）から、1 列目の「`GET` `POST` `/path`」を「メソッド パス」の形で集める */
function docRoutes(heading: string): string[] {
  const doc = readFileSync(join(root, "docs/security.md"), "utf8");
  const section = doc.match(/\n## 登録・認証の守り\n([\s\S]*?)(?=\n## |$)/)?.[1] ?? "";
  const table = section.split(`\n### ${heading}\n`)[1]?.split("\n### ")[0] ?? "";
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

/** Better Auth の API の 1 つ（関数に付いた path と options） */
const endpointSchema = z.object({
  path: z.string(),
  options: z.object({
    method: z.union([z.string(), z.array(z.string())]),
    metadata: z.object({ SERVER_ONLY: z.boolean().optional() }).optional(),
  }),
});

/** /api/auth で開いている Better Auth の API。src/infra/auth.ts と同じプラグインで組み立て、disabledPaths と SERVER_ONLY を除く */
function openAuthRoutes(): string[] {
  const source = readFileSync(join(root, "src/infra/auth.ts"), "utf8");
  const list = source.match(/const DISABLED_PATHS = \[([\s\S]*?)\];/)?.[1] ?? "";
  const disabled = new Set([...list.matchAll(/"([^"]+)"/g)].map((m) => m[1] ?? ""));
  assert.ok(disabled.has("/sign-in/email-otp"), "disabledPaths を読めていない");
  const auth = betterAuth({
    database: new DatabaseSync(":memory:"),
    secret: randomBytes(32).toString("base64"),
    baseURL: "https://member.example.jp",
    telemetry: { enabled: false },
    socialProviders: { line: { clientId: "id", clientSecret: "s" }, google: { clientId: "id", clientSecret: "s" } },
    user: { deleteUser: { enabled: true } },
    plugins: [
      emailOTP({ sendVerificationOTP: async () => {}, changeEmail: { enabled: true } }),
      passkey(),
      appTables,
      signUpCompletion,
    ],
  });
  const routes: string[] = [];
  for (const value of Object.values(auth.api)) {
    const endpoint = endpointSchema.safeParse({ path: value.path, options: value.options });
    if (!endpoint.success || endpoint.data.options.metadata?.SERVER_ONLY || disabled.has(endpoint.data.path)) continue;
    for (const method of [endpoint.data.options.method].flat()) routes.push(`${method} /api/auth${endpoint.data.path}`);
  }
  return [...new Set(routes)].sort();
}

test("docs/security.md「登録・認証の守り」のルートの表は、アプリのルートとちょうど一致する", () => {
  const code = codeRoutes();
  assert.ok(code.includes("POST /signup") && code.length > 40, `ルートを読めていない: ${code.join(", ")}`);
  const doc = docRoutes("ルートごとの値・メール・ログ・Cookie");
  assert.deepEqual(
    { 表に無い: code.filter((r) => !doc.includes(r)), アプリに無い: doc.filter((r) => !code.includes(r)) },
    { 表に無い: [], アプリに無い: [] },
  );
});

test("docs/security.md「登録・認証の守り」の /api/auth の表は、開いている Better Auth の API とちょうど一致する", () => {
  const open = openAuthRoutes();
  assert.ok(
    open.includes("POST /api/auth/sign-in/social") && open.length > 30,
    `API を読めていない: ${open.join(", ")}`,
  );
  assert.ok(!open.includes("POST /api/auth/sign-in/email-otp"), "閉じた API は含めない");
  const doc = docRoutes("/api/auth で開いている API");
  assert.deepEqual(
    { 表に無い: open.filter((r) => !doc.includes(r)), 開いていない: doc.filter((r) => !open.includes(r)) },
    { 表に無い: [], 開いていない: [] },
  );
});

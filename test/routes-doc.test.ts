// docs/security.md（会員）・docs/security-admin.md（サービス管理者）・docs/security-staff.md（事業者スタッフ）の「登録・認証の守り」の表が、アプリのルート（src/features の Hono の経路）と、/api/auth で開いている Better Auth の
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
import { Hono } from "hono";
import { z } from "zod";
// *.client.js を文字列として読み込めるようにする
import "./app.ts";
import { DISABLED_PATHS } from "../src/infra/disabled-paths.ts";
import { appTables } from "../src/infra/schema.ts";
import { signUpCompletion } from "../src/infra/signup-completion.ts";

// fileURLToPath で取る（.pathname は Windows で /D:/… の形になり、つなぐと壊れる）
const root = fileURLToPath(new URL("../", import.meta.url));

/** src/features の routes.ts が公開する Hono の経路を、「メソッド パス」の形で集める */
async function codeRoutes(): Promise<string[]> {
  const routes: string[] = [];
  for (const name of readdirSync(join(root, "src/features"))) {
    const feature: unknown = await import(`../src/features/${name}/routes.ts`);
    for (const value of Object.values(z.record(z.string(), z.unknown()).parse({ ...Object(feature) }))) {
      if (value instanceof Hono) routes.push(...value.routes.map((r) => `${r.method} ${r.path}`));
    }
  }
  return [...new Set(routes)].sort();
}

/** 文書 file の節「登録・認証の守り」の表（見出し heading の下）から、1 列目の「`GET` `POST` `/path`」を「メソッド パス」の形で集める */
function docRoutes(heading: string, file = "docs/security.md"): string[] {
  const doc = readFileSync(join(root, file), "utf8");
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
  const disabled = new Set(DISABLED_PATHS);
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

test("docs/security.md・docs/security-admin.md・docs/security-staff.md「登録・認証の守り」のルートの表は、アプリのルートとちょうど一致する", async () => {
  const code = await codeRoutes();
  assert.ok(code.includes("POST /signup") && code.length > 40, `ルートを読めていない: ${code.join(", ")}`);
  const heading = "ルートごとの値・メール・ログ・Cookie";
  const doc = [
    ...docRoutes(heading),
    ...docRoutes(heading, "docs/security-admin.md"),
    ...docRoutes(heading, "docs/security-staff.md"),
  ];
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

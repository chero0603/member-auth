// 認証設定（Better Auth 本体とプラグイン）から D1 のマイグレーション SQL を生成する。
// 既存の migrations/*.sql をメモリ上の SQLite に適用し、足りないテーブル・列だけを新しいファイルに書き出す。
//   npm run migration:generate -- <name>
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { getMigrations } from "better-auth/db/migration";
import { admin } from "better-auth/plugins/admin";
import { emailOTP } from "better-auth/plugins/email-otp";
import { organization } from "better-auth/plugins/organization";
import { passkey } from "@better-auth/passkey";
import { adminModels, adminTables, appTables, staffModels, staffTables, tenantSchema } from "../src/infra/schema.ts";

const dir = new URL("../migrations/", import.meta.url).pathname;
const name = (process.argv[2] ?? "update").replace(/[^a-z0-9_]/gi, "_");

const db = new DatabaseSync(":memory:");
const files = readdirSync(dir)
  .filter((f) => /^\d{4}_.*\.sql$/.test(f))
  .sort();
for (const f of files) db.exec(readFileSync(join(dir, f), "utf8"));

// スキーマに関わる設定は src/infra/auth.ts（会員）・src/infra/admin-auth.ts（サービス管理者）・src/infra/staff-auth.ts（事業者スタッフ）と揃える
const common = { database: db, telemetry: { enabled: false }, rateLimit: { storage: "database" } };
const emailCode = emailOTP({ sendVerificationOTP: async () => {} });
const systems = [
  { ...common, plugins: [emailCode, passkey(), appTables, admin()] },
  { ...common, ...adminModels, plugins: [emailCode, passkey(), adminTables] },
  { ...common, ...staffModels, plugins: [emailCode, passkey(), organization({ schema: tenantSchema }), staffTables] },
];
const statements = [];
for (const options of systems) {
  const { compileMigrations, toBeCreated, toBeAdded } = await getMigrations(options);
  if (toBeCreated.length || toBeAdded.length) statements.push((await compileMigrations()).trim());
}

if (statements.length === 0) {
  console.log("変更なし");
  process.exit(0);
}
const sql = statements.join("\n\n");
const next = String(files.length + 1).padStart(4, "0");
const out = join(dir, `${next}_${name}.sql`);
writeFileSync(out, `-- scripts/generate-migration.mjs で生成\n${sql}\n`);
console.log(`書き出し: ${out}`);

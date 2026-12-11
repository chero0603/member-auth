// 認証設定（Better Auth 本体とプラグイン）から D1 のマイグレーション SQL を生成する。
// 既存の migrations/*.sql をメモリ上の SQLite に適用し、足りないテーブル・列だけを新しいファイルに書き出す。
//   npm run migration:generate -- <name>
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { getMigrations } from "better-auth/db/migration";
import { emailOTP } from "better-auth/plugins/email-otp";
import { phoneNumber } from "better-auth/plugins/phone-number";
import { passkey } from "@better-auth/passkey";
import { appTables } from "../src/infra/schema.ts";

const dir = new URL("../migrations/", import.meta.url).pathname;
const name = (process.argv[2] ?? "update").replace(/[^a-z0-9_]/gi, "_");

const db = new DatabaseSync(":memory:");
const files = readdirSync(dir)
  .filter((f) => /^\d{4}_.*\.sql$/.test(f))
  .sort();
for (const f of files) db.exec(readFileSync(join(dir, f), "utf8"));

const { compileMigrations, toBeCreated, toBeAdded } = await getMigrations({
  database: db,
  telemetry: { enabled: false },
  rateLimit: { storage: "database" },
  // スキーマに関わる設定は src/infra/auth.ts と揃える
  plugins: [
    emailOTP({ sendVerificationOTP: async () => {} }),
    phoneNumber({ sendOTP: async () => {} }),
    passkey(),
    appTables,
  ],
});

if (toBeCreated.length === 0 && toBeAdded.length === 0) {
  console.log("変更なし");
  process.exit(0);
}
const sql = (await compileMigrations()).trim();
const next = String(files.length + 1).padStart(4, "0");
const out = join(dir, `${next}_${name}.sql`);
writeFileSync(out, `-- scripts/generate-migration.mjs で生成\n${sql}\n`);
console.log(`書き出し: ${out}`);

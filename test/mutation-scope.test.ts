// 変異テスト（kit.config.json の mutation）の対象と除外の分け方。除いてよいのは HTML の組み立てだけのファイル（#204）
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, posix } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { parseKitConfig } from "../kit/config.ts";
import { isTarget, type Target } from "../kit/mutation.ts";

const root = fileURLToPath(new URL("../", import.meta.url));
const read = (file: string) => readFileSync(join(root, file), "utf8");

/** src の下の .ts（リポジトリの直下からの / 区切りのパス） */
const sources = readdirSync(join(root, "src"), { recursive: true, encoding: "utf8" })
  .map((f) => posix.join("src", f.split("\\").join("/")))
  .filter((f) => f.endsWith(".ts"))
  .sort();

/** 画面の組み立てのファイル（共通の部品と、画面ごとの views.ts） */
const isView = (file: string) => file.startsWith("src/http/views/") || file.endsWith("/views.ts");

/** 画面の組み立てが読んでよいもの。HTML を作る道具と、ほかの画面の部品と、入力欄の定義だけ */
const viewImport = (from: string, spec: string) => {
  if (spec === "hono/html" || spec === "hono/utils/html") return true;
  if (!spec.startsWith(".")) return false;
  const file = posix.normalize(posix.join(dirname(from), spec));
  return isView(file) || file === "src/http/fields.ts";
};

/**
 * 対象から外れているのに、HTML の組み立てだけではないファイルと、その理由。経路の登録・セッション・認証・保存などを持つ処理は、
 * 外すと変異テストで強さを確かめられなくなる
 */
function leaks(target: Target, files: string[], text: (file: string) => string): string[] {
  return files
    .filter((file) => !isTarget(file, target))
    .flatMap((file) => {
      if (!isView(file)) return [`${file}: 画面の組み立てではない（src/http/views/ か views.ts だけ除ける）`];
      const specs = [...text(file).matchAll(/^\s*(?:import|export)\b[^;]*?\bfrom\s+"([^"]+)"/gms)].map(
        (m) => m[1] ?? "",
      );
      return specs
        .filter((spec) => !viewImport(file, spec))
        .map((spec) => `${file}: 画面の組み立て以外を読む（${spec}）`);
    });
}

const parsed = parseKitConfig(JSON.parse(read("kit.config.json")));
const mutation = "config" in parsed ? parsed.config.mutation : undefined;
assert.ok(mutation, "kit.config.json に mutation がある");

test("変異テストの対象から除くのは、HTML の組み立てだけのファイル。ほかの src の処理はすべて対象", () => {
  assert.deepEqual(leaks(mutation, sources, read), []);
});

test("ログイン・再認証・登録・退会・変更・パスキー・外部アカウント連携の処理（src/features の routes.ts など）は対象", () => {
  const features = sources.filter((f) => f.startsWith("src/features/") && !isView(f));
  assert.ok(features.length >= 14, `処理を読めていない: ${features.join(", ")}`);
  for (const file of features) assert.ok(isTarget(file, mutation), `${file} が対象から外れている`);
  for (const file of sources.filter(isView)) assert.ok(!isTarget(file, mutation), `${file} は画面の組み立てなので除く`);
});

test("処理をまとめて除く書き方や、画面の組み立てが処理を読み込む形は、漏れとして挙げる", () => {
  const dir = leaks({ ...mutation, exclude: [...(mutation.exclude ?? []), "src/features/"] }, sources, read);
  assert.ok(
    dir.includes("src/features/login/routes.ts: 画面の組み立てではない（src/http/views/ か views.ts だけ除ける）"),
  );
  assert.ok(
    dir.includes("src/features/account/routes.ts: 画面の組み立てではない（src/http/views/ か views.ts だけ除ける）"),
  );
  const view = "src/features/login/views.ts";
  const text = (file: string) =>
    file === view
      ? `import { html } from "hono/html";\nimport {\n  getSession,\n} from "../../http/session.ts";\n`
      : read(file);
  assert.deepEqual(
    leaks(mutation, sources, text).filter((l) => l.startsWith(view)),
    [`${view}: 画面の組み立て以外を読む（../../http/session.ts）`],
  );
  const routes = (file: string) => (file === view ? `export { login } from "./routes.ts";\n` : read(file));
  assert.deepEqual(
    leaks(mutation, sources, routes).filter((l) => l.startsWith(view)),
    [`${view}: 画面の組み立て以外を読む（./routes.ts）`],
  );
});

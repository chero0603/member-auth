// 原稿はテキストとして扱い、配信用ディレクトリには固定のファイルだけを生成する。
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { html } from "hono/html";
import { z } from "zod";

const text = z.string().trim().min(1);
const schema = z.strictObject({
  approved: z.boolean(),
  terms: text,
  privacy: text,
  faq: text,
  support: text,
  status: z.strictObject({ updated: text, impact: text, next: text }),
});
const titles = {
  status: "障害・メンテナンス情報",
  faq: "よくある質問",
  support: "お問い合わせ",
  terms: "利用規約",
  privacy: "プライバシーポリシー",
};

export async function buildGuide(source, dir, preview) {
  const content = schema.parse(JSON.parse(readFileSync(source, "utf8")));
  if (!preview && !content.approved) throw new Error("承認前の原稿は公開できません");
  const { updated, impact, next } = content.status;
  const nav = Object.entries(titles);
  mkdirSync(join(dir, "assets"), { recursive: true });
  copyFileSync("guide/app.css", join(dir, "assets/app.css"));
  copyFileSync("guide/_headers", join(dir, "_headers"));
  for (const [key, title] of nav) {
    const body =
      key === "status"
        ? html`<dl>
      <dt>更新日時</dt><dd>${updated}</dd>
      <dt>影響</dt><dd>${impact}</dd>
      <dt>次回更新予定</dt><dd>${next}</dd>
    </dl>`
        : html`<p>${content[key]}</p>`;
    const page = await html`<!doctype html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} | 会員サービス</title>
<link rel="stylesheet" href="/assets/app.css">
</head>
<body>
<header>会員サービス <span>ご利用案内</span></header>
${preview ? html`<aside>検証用サンプルです。実際のサービスに関するお知らせではありません。</aside>` : ""}
<main><h1>${title}</h1>${body}</main>
<nav aria-label="ご利用案内">${nav.map(([path, label]) => html`<a href="/${path}" ${key === path ? "aria-current=page" : ""}>${label}</a>`)}</nav>
</body></html>`;
    writeFileSync(join(dir, key + ".html"), page.valueOf());
    if (key === "status") writeFileSync(join(dir, "index.html"), page.valueOf());
  }
}

if (import.meta.main) {
  const [file] = process.argv.slice(2);
  if (!file || file === "--preview") {
    await buildGuide("guide/example.json", ".wrangler/guide/dist", true);
    copyFileSync("guide/wrangler.jsonc", ".wrangler/guide/wrangler.jsonc");
  } else {
    await buildGuide(file, "guide/dist", false);
  }
}

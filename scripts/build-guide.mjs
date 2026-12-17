// 原稿はテキストとして扱い、配信用ディレクトリには固定のファイルだけを生成する。
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { domainToUnicode, domainToASCII } from "node:url";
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

const previewOrigin = "https://guide.example.com";

// Node の URL パーサーは、不正な xn-- ラベルをそのまま返すことがある。
function invalidLabel(label) {
  if (!label.startsWith("xn--")) return false;
  const decoded = domainToUnicode(label);
  return !decoded || decoded === label || domainToASCII(decoded) !== label;
}

function publicOrigin(value) {
  const host = /^https:\/\/([a-z0-9.-]+)\/?$/i.exec(value)?.[1]?.toLowerCase();
  if (
    !host ||
    !z.regexes.domain.test(host) ||
    host.split(".").some(invalidLabel) ||
    /(^|\.)(example\.(com|net|org|jp)|example|invalid|test|localhost)$/.test(host)
  ) {
    throw new Error("公開 URL は仮ドメインを除く HTTPS のホストだけを指定してください");
  }
  return "https://" + host;
}

function releaseOrigin(content, authUrl, guideUrl) {
  if (!content.approved) throw new Error("承認前の原稿は公開できません");
  const sample = schema.parse(JSON.parse(readFileSync("guide/example.json", "utf8")));
  const fields = ({ terms, privacy, support, faq, status }) => [
    terms,
    privacy,
    support,
    faq,
    status.updated,
    status.impact,
    status.next,
  ];
  const normalize = (value) => value.replace(/\s+/g, " ");
  const examples = fields(sample).map(normalize);
  for (const value of fields(content)) {
    if (examples.some((example) => normalize(value).includes(example)))
      throw new Error("原稿に見本の項目が残っています");
    if (/guide\.example\.(com|jp)/i.test(value)) throw new Error("原稿に仮の URL が残っています");
  }
  const origin = publicOrigin(guideUrl);
  if (origin === publicOrigin(authUrl)) throw new Error("案内 URL は認証とは別のホストを指定してください");
  return origin;
}

export async function buildGuide(source, dir, preview, authUrl, guideUrl) {
  const content = schema.parse(JSON.parse(readFileSync(source, "utf8")));
  const origin = preview ? previewOrigin : releaseOrigin(content, authUrl, guideUrl);
  const links = {
    TERMS_URL: origin + "/terms",
    PRIVACY_URL: origin + "/privacy",
    SUPPORT_URL: origin + "/support",
    faq: origin + "/faq",
    status: origin + "/status",
  };
  if (!dir) return links;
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
  return links;
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const check = args[0] === "--check";
  if (check) args.shift();
  const [file, authUrl, guideUrl] = args;
  if (!check && (args.length === 0 || (args.length === 1 && file === "--preview"))) {
    const links = await buildGuide("guide/example.json", ".wrangler/guide/dist", true);
    copyFileSync("guide/wrangler.jsonc", ".wrangler/guide/wrangler.jsonc");
    console.log("検証用の設定例", links);
  } else {
    if (args.length !== 3) throw new Error("原稿ファイル、認証 URL、案内 URL の順に指定してください");
    const links = await buildGuide(file, check ? undefined : "guide/dist", false, authUrl, guideUrl);
    console.log(JSON.stringify(links, null, 2));
  }
}

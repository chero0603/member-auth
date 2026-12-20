import { html } from "hono/html";
import { type FieldError, FIELDS } from "../../http/fields.ts";
import { errorSummary, textField } from "../../http/views/fields.ts";
import { turnstileWidget } from "../../http/views/pages.ts";
import { alert, type Html, mailHelp, passkeyButton, postButton } from "../../http/views/layout.ts";

const AUTH_API = "/admin/api/auth";
const homeLink = html`<p><a href="/admin">管理画面に戻る</a></p>`;

export const adminLoginBody = (v: {
  email: string;
  errors: FieldError[];
  turnstileSiteKey: string | undefined;
}): Html => html`
<h1>管理画面にログイン</h1>
<p>管理者のメールアドレスに、6桁の認証コードを送ります。続けてパスキーで確認します。</p>
${errorSummary(v.errors)}
<form method="post" action="/admin/login" class="stack" novalidate>
${textField(FIELDS.email, v.email, v.errors)}
${turnstileWidget(v.turnstileSiteKey)}
<button type="submit" class="btn">コードを送る</button>
</form>
${mailHelp()}`;

export function adminPasskeyBody(v: { registered: boolean; next: string; label: string }): Html {
  const body = v.registered
    ? html`<h1>パスキーで確認</h1>
<p>管理の操作に進むため、登録したパスキーで確認してください。</p>
${passkeyButton("login", v.next, "パスキーで確認する", AUTH_API)}
<p class="small">パスキーを失くしたときは、ほかの管理者に「パスキーをやり直す」を頼んでください。</p>`
    : html`<h1>パスキーの登録</h1>
<p>管理画面を使うには、パスキーの登録が必要です。登録のあと、そのパスキーで確認します。</p>
<div class="passkey" data-passkey="register" data-next="/admin/passkey" data-name="${v.label}" data-api="${AUTH_API}">
<button type="button" class="btn btn-passkey" hidden>パスキーを登録する</button>
<p class="passkey-status alert error" role="alert" hidden></p>
<p class="passkey-unsupported alert error" hidden>この端末・ブラウザはパスキーに対応していません。SafariやChromeで開き直してください。</p>
</div>`;
  return html`${body}
<noscript><p class="alert error">この機能はJavaScriptが有効なブラウザでだけ使えます。</p></noscript>
${postButton("/admin/logout", "ログアウト", "btn btn-plain")}`;
}

export const adminHomeBody = (email: string): Html => html`
<h1>管理画面</h1>
<p>${email} でログインしています。</p>
<div class="stack">
<a class="btn btn-plain" href="/admin/admins">管理者</a>
<a class="btn btn-plain" href="/admin/log">操作の記録</a>
${postButton("/admin/logout", "ログアウト", "btn btn-plain")}
</div>`;

/** 管理者 1 人の行。operations は、今の状態でできる操作 */
export type AdminRow = { id: string; email: string; status: string; operations: { path: string; label: string }[] };

const adminRow = (
  admin: AdminRow,
) => html`<li class="with-actions"><div>${admin.email}<span class="tag">${admin.status}</span>
<p class="small">ID: ${admin.id}</p></div>
<div class="actions">${admin.operations.map((o) => postButton(`/admin/admins/${admin.id}/${o.path}`, o.label, "btn btn-small btn-danger-outline"))}</div></li>`;

export const adminsBody = (v: {
  admins: AdminRow[];
  errors: FieldError[];
  email: string;
  notice: string | null;
  failed: boolean;
}): Html => html`
<h1>管理者</h1>
${alert(v.notice, v.failed ? "error" : "info")}${errorSummary(v.errors)}
<section><ul class="rows">${v.admins.map(adminRow)}</ul></section>
<section><h2>管理者を招待する</h2>
<p class="small">招待は7日間有効です。期限切れや停止中の管理者も、もう一度招待できます。</p>
<form method="post" action="/admin/admins/invite" class="stack" novalidate>
${textField(FIELDS.email, v.email, v.errors)}
<button type="submit" class="btn">招待する</button>
</form></section>
${homeLink}`;

export const auditLogBody = (v: {
  entries: { action: string; targetId: string; at: string; actor: string }[];
  page: number;
  hasNext: boolean;
}): Html => html`
<h1>操作の記録</h1>
<p class="small">1年を過ぎた記録は消えます。</p>
<section>${
  v.entries.length
    ? html`<ul class="rows">${v.entries.map(
        (e) =>
          html`<li><div>${e.action}<p class="small">${e.at}　${e.actor}<br>対象の ID: ${e.targetId}</p></div></li>`,
      )}</ul>`
    : html`<p>記録はありません。</p>`
}</section>
${v.page > 1 ? html`<p><a href="/admin/log?page=${v.page - 1}">新しい記録</a></p>` : ""}
${v.hasNext ? html`<p><a href="/admin/log?page=${v.page + 1}">前の記録</a></p>` : ""}
${homeLink}`;

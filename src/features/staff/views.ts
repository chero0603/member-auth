import { html } from "hono/html";
import type { FieldError } from "../../http/fields.ts";
import { FIELDS } from "../../http/fields.ts";
import { errorSummary, textField } from "../../http/views/fields.ts";
import { turnstileWidget } from "../../http/views/pages.ts";
import { alert, type Html, mailHelp, postButton, scopedPasskey } from "../../http/views/layout.ts";

const API = "/staff/api/auth";
const homeLink = html`<p><a href="/staff">事業者の画面のトップに戻る</a></p>`;

export const staffLoginBody = (v: {
  next: string;
  email: string;
  errors: FieldError[];
  turnstileSiteKey: string | undefined;
}): Html => html`
<h1>事業者の画面にログイン</h1>
<p>施設などを運営する事業者のスタッフ用の画面です。会員の方は<a href="/login">こちら</a>からログインしてください。</p>
${scopedPasskey({
  api: API,
  mode: "login",
  next: v.next,
  label: "パスキーでログインする",
  failed: "ログインできませんでした。もう一度お試しいただくか、メールアドレスでログインしてください。",
})}
<section><h2>メールアドレスでログイン</h2>
<p>招待されたメールアドレスに、6桁の認証コードを送ります。</p>
${errorSummary(v.errors)}
<form method="post" action="/staff/login" class="stack" novalidate>
${textField(FIELDS.email, v.email, v.errors)}
${turnstileWidget(v.turnstileSiteKey)}
<button type="submit" class="btn btn-plain">コードを送る</button>
</form>
${mailHelp()}</section>`;

export const staffHomeBody = (v: {
  email: string;
  /** role は役割の呼び名 */
  tenants: { id: string; name: string; disabled: boolean; role: string }[];
  invitations: { id: string; name: string }[];
  notice: string | null;
  failed: boolean;
}): Html => html`
<h1>事業者の画面</h1>
<p>${v.email} でログインしています。</p>
${alert(v.notice, v.failed ? "error" : "info")}
${
  v.invitations.length
    ? html`<section><h2>届いている招待</h2><ul class="rows">${v.invitations.map(
        (i) => html`<li class="with-actions"><div>${i.name}</div>
<div class="actions">${postButton(`/staff/invitations/${i.id}/accept`, "参加する", "btn btn-small")}</div></li>`,
      )}</ul></section>`
    : ""
}
<section><h2>所属している事業者</h2>${
  v.tenants.length
    ? html`<ul class="rows">${v.tenants.map((t) =>
        t.disabled
          ? html`<li><div>${t.name}<span class="tag">停止中</span></div></li>`
          : html`<li><div><a href="/staff/t/${t.id}">${t.name}</a><span class="tag">${t.role}</span></div></li>`,
      )}</ul>`
    : html`<p>所属している事業者はありません。</p>`
}</section>
<div class="stack">
<a class="btn btn-plain" href="/staff/passkey">パスキーを登録する</a>
${postButton("/staff/logout", "ログアウト", "btn btn-plain")}
</div>`;

/** スタッフ 1 人の行。roles は変えられる役割（id と呼び名）、removable は解除できるか */
export type StaffRow = {
  id: string;
  email: string;
  role: string;
  roles: { id: string; label: string }[];
  removable: boolean;
};

/** 事業者の画面。manage は、スタッフを管理できる人（代表者・管理者）にだけ渡す */
export const staffTenantBody = (v: {
  id: string;
  name: string;
  role: string;
  notice: string | null;
  failed: boolean;
  manage: {
    members: StaffRow[];
    invitations: { id: string; email: string; role: string; cancellable: boolean }[];
    invitable: { id: string; label: string }[];
    errors: FieldError[];
    email: string;
  } | null;
}): Html => {
  const base = `/staff/t/${v.id}`;
  return html`
<h1>${v.name}</h1>
<p>あなたの役割: ${v.role}</p>
${alert(v.notice, v.failed ? "error" : "info")}
${v.manage ? manageSection(base, v.manage) : ""}
<p><a href="/staff">ほかの事業者に切り替える</a></p>`;
};

const roleSelect = (roles: { id: string; label: string }[], label: string) => html`
<label>${label}<select name="role">${roles.map((r) => html`<option value="${r.id}">${r.label}</option>`)}</select></label>`;

const manageSection = (base: string, m: NonNullable<Parameters<typeof staffTenantBody>[0]["manage"]>) => html`
${errorSummary(m.errors)}
<section><h2>スタッフ</h2><ul class="rows">${m.members.map(
  (s) => html`<li class="with-actions"><div>${s.email}<span class="tag">${s.role}</span></div>
<div class="actions">${
    s.roles.length
      ? html`<form method="post" action="${base}/members/${s.id}/role">${roleSelect(s.roles, "役割")}<button type="submit" class="btn btn-small">変更する</button></form>`
      : ""
  }${s.removable ? postButton(`${base}/members/${s.id}/remove`, "解除する", "btn btn-small btn-danger-outline") : ""}</div></li>`,
)}</ul></section>
<section><h2>招待中</h2>${
  m.invitations.length
    ? html`<ul class="rows">${m.invitations.map(
        (i) => html`<li class="with-actions"><div>${i.email}<span class="tag">${i.role}</span></div>
<div class="actions">${i.cancellable ? postButton(`${base}/invitations/${i.id}/cancel`, "招待を取り消す", "btn btn-small btn-danger-outline") : ""}</div></li>`,
      )}</ul>`
    : html`<p>招待中の人はいません。</p>`
}
<p class="small">招待された人は、7日以内に事業者の画面（このページを開いたアドレス）にログインして参加します。招待のメールにリンクは入らないので、アドレスは本人に直接伝えてください。</p>
<form method="post" action="${base}/invite" class="stack" novalidate>
${textField(FIELDS.email, m.email, m.errors)}
${roleSelect(m.invitable, "役割")}
<button type="submit" class="btn">招待する</button>
</form></section>`;

export const staffTenantUnavailableBody = (): Html => html`
<h1>この事業者の画面は使えません</h1>
<p>所属していないか、事業者の利用が停止されています。事業者の代表者にお問い合わせください。</p>
${homeLink}`;

export const staffPasskeyBody = (deviceName: string): Html => html`
<h1>パスキーの登録</h1>
<p>登録すると、次からはメールのコードの代わりに、スマホの顔認証・指紋認証・画面ロックでログインできます。</p>
${scopedPasskey({
  api: API,
  mode: "register",
  next: "/staff?done=passkey",
  label: "パスキーを登録する",
  name: deviceName,
  failed: "登録できませんでした。もう一度お試しください。",
})}
${homeLink}`;

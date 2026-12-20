import { html } from "hono/html";
import { type FieldError, FIELDS } from "../../http/fields.ts";
import { errorSummary, textField } from "../../http/views/fields.ts";
import { turnstileWidget } from "../../http/views/pages.ts";
import { alert, type Html, mailHelp, postButton, scopedPasskey } from "../../http/views/layout.ts";

/** パスキーのボタン。会員とは別の API を使い、失敗したときの案内も管理画面のものにする */
const adminPasskey = (v: { mode: "login" | "register"; next: string; label: string; name?: string; failed: string }) =>
  scopedPasskey({ api: "/admin/api/auth", ...v });
const homeLink = html`<p><a href="/admin">管理画面に戻る</a></p>`;

const LOGIN_FAILED =
  "ログインできませんでした。もう一度お試しください。パスキーを失くしたときは、ほかの管理者に「パスキーをやり直す」を頼んでください。";

/** confirming は、ログイン中の人の本人確認 */
export function adminLoginBody(v: {
  confirming: boolean;
  next: string;
  email: string;
  errors: FieldError[];
  turnstileSiteKey: string | undefined;
}): Html {
  const passkey = (label: string) => adminPasskey({ mode: "login", next: v.next, label, failed: LOGIN_FAILED });
  if (v.confirming)
    return html`
<h1>パスキーで確認</h1>
<p>管理の操作に進むため、登録したパスキーで確認してください。</p>
${passkey("パスキーで確認する")}
${homeLink}`;
  return html`
<h1>管理画面にログイン</h1>
${passkey("パスキーでログインする")}
<section><h2>はじめて使う方・パスキーをやり直す方</h2>
<p>パスキーを登録するため、招待されたメールアドレスに6桁の認証コードを送ります。登録済みの方には届きません。</p>
${errorSummary(v.errors)}
<form method="post" action="/admin/login" class="stack" novalidate>
${textField(FIELDS.email, v.email, v.errors)}
${turnstileWidget(v.turnstileSiteKey)}
<button type="submit" class="btn btn-plain">コードを送る</button>
</form>
${mailHelp()}</section>`;
}

export const adminPasskeyBody = (deviceName: string): Html => html`
<h1>パスキーの登録</h1>
<p>管理画面には、パスキーでログインします。登録のあと、ログイン画面に戻ります。</p>
${adminPasskey({
  mode: "register",
  next: "/admin/login",
  label: "パスキーを登録する",
  name: deviceName,
  failed: "登録できませんでした。「ログアウト」を押して、最初からやり直してください。",
})}
${postButton("/admin/logout", "ログアウト", "btn btn-plain")}`;

export const adminHomeBody = (email: string): Html => html`
<h1>管理画面</h1>
<p>${email} でログインしています。</p>
<div class="stack">
<a class="btn btn-plain" href="/admin/tenants">事業者</a>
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
<p class="small">招待された人は、7日以内にパスキーを登録します。期限切れや停止中の管理者も、もう一度招待できます。</p>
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

export const tenantsBody = (v: {
  tenants: { id: string; name: string; status: string }[];
  errors: FieldError[];
  name: string;
}): Html => html`
<h1>事業者</h1>
${errorSummary(v.errors)}
<section>${
  v.tenants.length
    ? html`<ul class="rows">${v.tenants.map(
        (t) =>
          html`<li><div><a href="/admin/tenants/${t.id}">${t.name}</a><span class="tag">${t.status}</span></div></li>`,
      )}</ul>`
    : html`<p>事業者はまだありません。</p>`
}</section>
<section><h2>事業者を作成する</h2>
<p class="small">作成したあと、事業者の画面で代表者を招待します。</p>
<form method="post" action="/admin/tenants" class="stack" novalidate>
${textField(FIELDS.tenantName, v.name, v.errors)}
<button type="submit" class="btn">作成する</button>
</form></section>
${homeLink}`;

/** 事業者 1 件の画面。invitations の cancellable は、取り消せる（参加待ち）か */
export const tenantBody = (v: {
  tenant: { id: string; name: string; status: string; disabled: boolean };
  members: { email: string; role: string }[];
  invitations: { id: string; email: string; role: string; status: string; expires: string; cancellable: boolean }[];
  errors: FieldError[];
  email: string;
  notice: string | null;
  failed: boolean;
  /** 事業者の画面のログインの URL（招待した人に伝えてもらう） */
  staffLoginUrl: string;
}): Html => {
  const base = `/admin/tenants/${v.tenant.id}`;
  return html`
<h1>${v.tenant.name}<span class="tag">${v.tenant.status}</span></h1>
<p class="small">ID: ${v.tenant.id}</p>
${alert(v.notice, v.failed ? "error" : "info")}${errorSummary(v.errors)}
<section><h2>スタッフ</h2>${
    v.members.length
      ? html`<ul class="rows">${v.members.map((m) => html`<li><div>${m.email}<span class="tag">${m.role}</span></div></li>`)}</ul>`
      : html`<p>まだ誰も参加していません。</p>`
  }</section>
<section><h2>招待</h2>${
    v.invitations.length
      ? html`<ul class="rows">${v.invitations.map(
          (
            i,
          ) => html`<li class="with-actions"><div>${i.email}<span class="tag">${i.role}</span><span class="tag">${i.status}</span>
<p class="small">期限: ${i.expires}</p></div>
<div class="actions">${i.cancellable ? postButton(`${base}/invitations/${i.id}/cancel`, "招待を取り消す", "btn btn-small btn-danger-outline") : ""}</div></li>`,
        )}</ul>`
      : html`<p>招待はありません。</p>`
  }
${
  v.tenant.disabled
    ? html`<p>停止中の事業者には招待できません。</p>`
    : html`<p class="small">招待された人は、7日以内に事業者の画面（${v.staffLoginUrl}）にログインして参加します。このアドレスは、本人に直接伝えてください。ここから送るのは代表者への招待です。同じ人を招待し直すと、前の招待は使えなくなります。</p>
<form method="post" action="${base}/invite" class="stack" novalidate>
${textField(FIELDS.email, v.email, v.errors)}
<button type="submit" class="btn">招待する</button>
</form>`
}</section>
<section><h2>利用の停止</h2>${
    v.tenant.disabled
      ? html`<p>停止中です。再開すると、スタッフはすぐに事業者の画面を使えるようになります。</p>${postButton(`${base}/enable`, "再開する", "btn btn-plain")}`
      : html`<p>停止すると、ログイン中のスタッフもすぐに事業者の画面を使えなくなり、招待でも参加できなくなります。</p>${postButton(`${base}/disable`, "停止する", "btn btn-danger")}`
  }</section>
<p><a href="/admin/tenants">事業者の一覧に戻る</a></p>`;
};

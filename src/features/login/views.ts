import { html } from "hono/html";
import { alert, type Html, passkeyButton, postButton } from "../../http/views/layout.ts";

// ---------- ログイン ----------

export type LoginView = {
  line: boolean;
  google: boolean;
  email: boolean;
  phone: boolean;
  error?: string | null;
  notice?: string | null;
  termsUrl?: string | undefined;
  privacyUrl?: string | undefined;
};

export function loginBody(v: LoginView): Html {
  return html`
<h1>ログイン・会員登録</h1>
<p>${[v.line && "LINE", v.google && "Google", v.email && "メールアドレス"].filter(Boolean).join("・")}でログインできます。<br>初めての方は、そのまま会員登録になります。</p>
${v.phone ? html`<p class="small">電話番号でのログインは、会員登録の済んだ方が使えます。スマホを買い替えても、同じ電話番号ならログインできます。</p>` : ""}
${alert(v.error)}${alert(v.notice, "info")}
<div class="stack">
${passkeyButton("login", "/mypage", "顔・指紋でログイン")}
${v.line ? postButton("/login/line", "LINEでログイン", "btn btn-line") : ""}
${v.google ? postButton("/login/google", "Googleでログイン", "btn btn-google") : ""}
${v.email ? html`<a class="btn btn-plain" href="/login/email">メールアドレスでログイン</a>` : ""}
${v.phone ? html`<a class="btn btn-plain" href="/login/phone">電話番号（SMS）でログイン</a>` : ""}
${!v.line && !v.google && !v.email ? html`<p class="alert error">ログイン方法が設定されていません（管理者向け：README の手順で認証情報を登録してください）。</p>` : ""}
</div>
${termsNote(v)}`;
}

/** 利用規約・プライバシーポリシーへの同意の案内。どちらの URL もなければ出さない */
function termsNote({ termsUrl, privacyUrl }: Pick<LoginView, "termsUrl" | "privacyUrl">): Html | string {
  if (!termsUrl && !privacyUrl) return "";
  return html`<p class="small">ログインすると、${termsUrl ? html`<a href="${termsUrl}">利用規約</a>` : ""}${termsUrl && privacyUrl ? "と" : ""}${privacyUrl ? html`<a href="${privacyUrl}">プライバシーポリシー</a>` : ""}に同意したものとみなします。</p>`;
}

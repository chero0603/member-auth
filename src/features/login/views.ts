import { html } from "hono/html";
import { alert, type Html, passkeyButton, postButton } from "../../http/views/layout.ts";

// ---------- ログイン ----------

export type LoginView = {
  line: boolean;
  google: boolean;
  email: boolean;
  error?: string | null;
  /** 利用を停止した会員（docs/rules.md「会員の利用停止」）。お問い合わせ先が設定されていればリンクにする */
  suspended?: { supportUrl: string | undefined };
  notice?: string | null;
  termsUrl?: string | undefined;
  privacyUrl?: string | undefined;
};

const suspendedAlert = (supportUrl: string | undefined) =>
  html`<p class="alert error" role="alert">この会員情報は、運営が利用を停止しています。再開をご希望の場合や、心当たりがない場合は、${supportUrl ? html`<a href="${supportUrl}">お問い合わせ</a>ください。` : "運営へお問い合わせください。"}</p>`;

export function loginBody(v: LoginView): Html {
  return html`
<h1>ログイン・会員登録</h1>
<p>${[v.line && "LINE", v.google && "Google", v.email && "メールアドレス"].filter(Boolean).join("・")}でログインできます。<br>初めての方は、そのまま会員登録になります。</p>
${alert(v.error)}${v.suspended ? suspendedAlert(v.suspended.supportUrl) : ""}${alert(v.notice, "info")}
<div class="stack">
${passkeyButton("login", "/mypage", "顔・指紋でログイン")}
${v.line ? postButton("/login/line", "LINEでログイン", "btn btn-line") : ""}
${v.google ? postButton("/login/google", "Googleでログイン", "btn btn-google") : ""}
${v.email ? html`<a class="btn btn-plain" href="/login/email">メールアドレスでログイン</a>` : ""}
${!v.line && !v.google && !v.email ? html`<p class="alert error">ログイン方法が設定されていません（管理者向け：docs/production.md の手順で認証情報を登録してください）。</p>` : ""}
</div>
<p class="small"><a href="/help/recovery">メールアドレスが使えなくなった方</a></p>
${termsNote(v)}`;
}

/** 利用規約・プライバシーポリシーへの同意の案内。どちらの URL もなければ出さない */
function termsNote({ termsUrl, privacyUrl }: Pick<LoginView, "termsUrl" | "privacyUrl">): Html | string {
  if (!termsUrl && !privacyUrl) return "";
  return html`<p class="small">ログインすると、${termsUrl ? html`<a href="${termsUrl}">利用規約</a>` : ""}${termsUrl && privacyUrl ? "と" : ""}${privacyUrl ? html`<a href="${privacyUrl}">プライバシーポリシー</a>` : ""}に同意したものとみなします。</p>`;
}

// 複数の機能で使う画面（メールアドレスの入力、確認コードの入力、確認、お知らせ）
import { html } from "hono/html";
import { alert, mailHelp, postButton, resendButton, type Html } from "./layout.ts";

export function emailEntryBody(v: {
  error?: string | null | undefined;
  email?: string | undefined;
  turnstileSiteKey?: string | undefined;
  action?: string;
  heading?: string;
}): Html {
  return html`
<h1>${v.heading ?? "メールアドレスでログイン"}</h1>
<p>入力したメールアドレスに、6桁のログインコードを送ります。パスワードは使いません。</p>
${alert(v.error)}
<form method="post" action="${v.action ?? "/login/email"}" class="stack">
<label for="email">メールアドレス</label>
<input id="email" name="email" type="email" inputmode="email" autocomplete="email" required value="${v.email ?? ""}">
${v.turnstileSiteKey ? html`<div class="cf-turnstile" data-sitekey="${v.turnstileSiteKey}" data-language="ja"></div>` : ""}
<button type="submit" class="btn">コードを送る</button>
</form>
${mailHelp()}
<p><a href="/">ログイン画面に戻る</a></p>`;
}

export function codeBody(v: {
  heading: string;
  /** 送り先（伏せ字にしたメールアドレス） */
  destination: string;
  action: string;
  resendAction: string;
  /** 再送できるまでの秒数 */
  resendWait?: number;
  error?: string | null | undefined;
  notice?: string | null | undefined;
  backHref: string;
}): Html {
  return html`
<h1>${v.heading}</h1>
<p>${v.destination} に6桁のコードを送りました。5分以内に入力してください。</p>
${alert(v.error)}${alert(v.notice, "info")}
<form method="post" action="${v.action}" class="stack">
<label for="otp">確認コード（6桁）</label>
<input id="otp" name="otp" type="text" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" required class="code">
<button type="submit" class="btn">確認する</button>
</form>
${resendButton(v.resendAction, "コードを再送する", v.resendWait ?? 0)}
${mailHelp()}
<p><a href="${v.backHref}">戻る</a></p>`;
}

export function confirmBody(v: {
  heading: string;
  lines: string[];
  action: string;
  button: string;
  danger?: boolean;
  error?: string | null;
}): Html {
  return html`
<h1>${v.heading}</h1>
${alert(v.error)}
${v.lines.map((l) => html`<p>${l}</p>`)}
<div class="stack">
${postButton(v.action, v.button, v.danger ? "btn btn-danger" : "btn")}
<a class="btn btn-plain" href="/mypage">やめる</a>
</div>`;
}

export function messageBody(v: { heading: string; text: string; href: string; link: string }): Html {
  return html`
<h1>${v.heading}</h1>
<p>${v.text}</p>
<a class="btn" href="${v.href}">${v.link}</a>`;
}

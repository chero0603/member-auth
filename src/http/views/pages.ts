// 複数の機能で使う画面（メールアドレスの入力、確認コードの入力、確認、お知らせ）
import { html } from "hono/html";
import { codeField, type FieldError, FIELDS } from "../fields.ts";
import { errorSummary, textField } from "./fields.ts";
import { alert, mailHelp, postButton, resendButton, type Html } from "./layout.ts";

/** Turnstile（ボット対策）の確認。サイトキーが無ければ出さない */
export const turnstileWidget = (siteKey: string | undefined) =>
  siteKey ? html`<div class="cf-turnstile" data-sitekey="${siteKey}" data-language="ja"></div>` : "";

export function emailEntryBody(v: {
  errors?: FieldError[];
  email?: string | undefined;
  turnstileSiteKey?: string | undefined;
  action?: string;
  heading?: string;
}): Html {
  const login = !v.action || v.action === "/login/email";
  return html`
<h1>${v.heading ?? "メールアドレスでログイン"}</h1>
<p>入力したメールアドレスに、6桁の認証コードを送ります。パスワードは使いません。</p>
${errorSummary(v.errors ?? [])}
<form method="post" action="${v.action ?? "/login/email"}" class="stack" novalidate>
${textField(FIELDS.email, v.email, v.errors)}
${turnstileWidget(v.turnstileSiteKey)}
<button type="submit" class="btn">コードを送る</button>
</form>
${mailHelp()}
${login ? html`<p class="small"><a href="/help/recovery">メールアドレスが使えなくなった方</a></p>` : ""}
<p><a href="/">ログイン画面に戻る</a></p>`;
}

/** 確認コードの画面の状態。誤りがあるときは、送ったコード（整形したもの）を欄に戻す */
export type CodeState = { errors?: FieldError[]; notice?: string | null; otp?: string };

export function codeBody(
  v: CodeState & {
    heading: string;
    /** 送り先（伏せ字にしたメールアドレス） */
    destination: string;
    action: string;
    resendAction: string;
    /** 再送できるまでの秒数 */
    resendWait?: number;
    backHref: string;
  },
): Html {
  return html`
<h1>${v.heading}</h1>
<p>${v.destination} に6桁のコードを送りました。5分以内に入力してください。</p>
${errorSummary(v.errors ?? [])}${alert(v.notice, "info")}
<form method="post" action="${v.action}" class="stack" novalidate>
${textField(codeField("otp"), v.otp ?? "", v.errors)}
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

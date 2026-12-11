import { html } from "hono/html";
import { alert, type Html, passkeyButton, postButton } from "../../http/views/layout.ts";

export function reauthBody(v: {
  purpose: string;
  passkey: boolean;
  line: boolean;
  google: boolean;
  email: string | null;
  /** 伏せ字にした電話番号（SMS で確認できるとき） */
  phone: string | null;
  error?: string | null;
}): Html {
  return html`
<h1>本人確認</h1>
<p>「${v.purpose}」の前に、本人確認のためもう一度ログインしてください。</p>
${alert(v.error)}
<div class="stack">
${v.passkey ? passkeyButton("reauth", "/reauth/done", "顔・指紋で確認") : ""}
${v.line ? postButton("/reauth/line", "LINEで確認", "btn btn-line") : ""}
${v.google ? postButton("/reauth/google", "Googleで確認", "btn btn-google") : ""}
${v.email ? postButton("/reauth/email", `メール（${v.email}）にコードを送る`, "btn btn-plain") : ""}
${v.phone ? postButton("/reauth/phone", `SMS（${v.phone}）にコードを送る`, "btn btn-plain") : ""}
<a class="btn btn-plain" href="/reauth/cancel">やめる</a>
</div>`;
}

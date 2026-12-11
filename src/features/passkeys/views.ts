import { html } from "hono/html";
import type { Html } from "../../http/views/layout.ts";

export function passkeyAddBody(label: string): Html {
  return html`
<h1>顔・指紋でログインできるようにする</h1>
<p>この端末にパスキーを保存します。次回から、ログイン画面の「顔・指紋でログイン」でログインできます。</p>
<p class="small">iCloudキーチェーンやGoogleパスワードマネージャーを使っていれば、同じアカウントのほかの端末でも使えます。</p>
<div class="passkey" data-passkey="register" data-next="/mypage?done=passkey" data-name="${label}">
<button type="button" class="btn btn-passkey" hidden>この端末に保存する</button>
<p class="passkey-status alert error" role="alert" hidden></p>
<noscript><p class="alert error">この機能はJavaScriptが有効なブラウザでだけ使えます。</p></noscript>
<p class="passkey-unsupported alert error" hidden>この端末・ブラウザはパスキーに対応していません。LINEアプリ内で開いている場合は、SafariやChromeで開き直してください。</p>
</div>
<p><a href="/mypage">マイページに戻る</a></p>`;
}

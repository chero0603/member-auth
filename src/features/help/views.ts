// 案内のページ（メールアドレス・電話番号が使えなくなった方。docs/rules.md「設計書からの変更点」）
import { html } from "hono/html";
import type { Html } from "../../http/views/layout.ts";

export type RecoveryView = {
  /** 使えるログイン方法（設定済みのもの） */
  line: boolean;
  google: boolean;
  /** お問い合わせ先（https: のページか mailto:）。無ければ、お問い合わせの案内を出さない */
  supportUrl: string | undefined;
};

export function recoveryBody(v: RecoveryView): Html {
  const others = ["顔・指紋（パスキー）", v.line && "LINE", v.google && "Google"].filter(Boolean).join("・");
  return html`
<h1>メールアドレスが使えなくなった方</h1>
<p>メールアドレスが使えなくなっても、ほかのログイン方法（${others}）を登録していれば、そのままログインできます。</p>
<section>
<h2>ほかのログイン方法を登録している方</h2>
<ol>
<li>ログイン画面で、登録しているログイン方法（${others}）を押してログインします。</li>
<li>マイページの「ログイン方法」で、メールアドレスの「変更」を押し、新しいメールアドレスを登録します（届いた6桁のコードを入力します）。</li>
</ol>
<p><a class="btn" href="/">ログイン画面へ</a></p>
</section>
${
  v.supportUrl
    ? html`<section>
<h2>ほかのログイン方法を登録していない方</h2>
<p>ご本人であることを確かめたうえで、運営がメールアドレスを変更します。<a href="${v.supportUrl}">お問い合わせ</a>ください。</p>
</section>`
    : ""
}
<section>
<h2>電話番号が使えなくなった方</h2>
<p>電話番号はログインには使いません。ログインして、マイページで電話番号を変更してください。</p>
</section>`;
}

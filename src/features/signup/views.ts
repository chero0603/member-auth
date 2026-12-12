// 新規登録の画面（メールのコードで本人を確かめたあと、会員を作る前）
import { html } from "hono/html";
import {
  errorSummary,
  type FieldError,
  FIELDS,
  kanaFields,
  type KanaValues,
  nameFields,
  type NameValues,
  textField,
} from "../../http/views/fields.ts";
import { type Html, postButton } from "../../http/views/layout.ts";

export type SignUpView = {
  /** 本人を確かめたメールアドレス */
  email: string;
  values: NameValues & KanaValues & { phone?: string | undefined };
  errors?: FieldError[];
};

export function signUpBody(v: SignUpView): Html {
  const errors = v.errors ?? [];
  return html`
<h1>会員情報の登録</h1>
<p>あと少しで登録が完了します。お名前と電話番号を入力してください。</p>
${errorSummary(errors)}
<form method="post" action="/signup" class="stack" novalidate>
${nameFields(v.values, errors)}
${kanaFields(v.values, errors)}
<p class="sub">メールアドレス：${v.email}（確認済み）</p>
${textField(FIELDS.phone, v.values.phone, errors)}
<button type="submit" class="btn">登録する</button>
</form>
<div class="stack">
${postButton("/signup/cancel", "登録をやめる", "btn btn-plain")}
</div>`;
}

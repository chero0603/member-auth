import { html } from "hono/html";
import { FIELDS, type FieldError } from "../../http/fields.ts";
import {
  textField,
  errorSummary,
  kanaFields,
  type KanaValues,
  nameFields,
  type NameValues,
} from "../../http/views/fields.ts";
import type { Html } from "../../http/views/layout.ts";

export function profileBody(v: { values: NameValues & KanaValues; errors?: FieldError[]; backHref: string }): Html {
  const errors = v.errors ?? [];
  return html`
<h1>お名前の変更</h1>
${errorSummary(errors)}
<form method="post" action="/profile" class="stack" novalidate>
${nameFields(v.values, errors)}
${kanaFields(v.values, errors)}
<button type="submit" class="btn">変更する</button>
</form>
<p><a href="${v.backHref}">戻る</a></p>`;
}

export function publicBody(username: string, saved: boolean, errors: FieldError[] = []): Html {
  return html`<h1>公開プロフィール</h1>
${saved ? html`<p role="status">公開プロフィールを更新しました。</p>` : ""}
<p>ユーザーネームの設定は任意です。ほかの会員に見せてもよい名前を選んでください。</p>
${errorSummary(errors)}
<form method="post" action="/public-profile" class="stack" novalidate>
${textField(FIELDS.username, username, errors)}
<button class="btn" type="submit">保存する</button>
</form>
<form method="post" action="/public-profile/delete" class="stack"><button class="btn btn-plain" type="submit">ユーザーネームを削除</button></form>
<p><a href="/mypage">マイページに戻る</a></p>`;
}

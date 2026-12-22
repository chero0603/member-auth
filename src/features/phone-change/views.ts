import { html } from "hono/html";
import { type FieldError, FIELDS } from "../../http/fields.ts";
import { errorSummary, textField } from "../../http/views/fields.ts";
import { type Html, postButton } from "../../http/views/layout.ts";

/** 登録するまでマイページは開けないので、戻る先の代わりにログアウトを出す */
export function phoneChangeBody(v: {
  errors: FieldError[];
  /** 送った値（誤りがあったときに入力欄に戻す） */
  phone: string | undefined;
}): Html {
  return html`
<h1>電話番号の登録</h1>
<p>ご連絡に使う携帯電話番号を入力してください。電話番号を登録すると、マイページを使えます。</p>
${errorSummary(v.errors)}
<form method="post" action="/phone/change" class="stack" novalidate>
${textField(FIELDS.phone, v.phone, v.errors)}
<button type="submit" class="btn">登録する</button>
</form>
${postButton("/logout", "ログアウト", "btn btn-plain")}`;
}

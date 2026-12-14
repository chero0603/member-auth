import { html } from "hono/html";
import { type FieldError, FIELDS } from "../../http/fields.ts";
import { errorSummary, textField } from "../../http/views/fields.ts";
import type { Html } from "../../http/views/layout.ts";

export function phoneChangeBody(v: {
  /** 今の電話番号。未登録なら null */
  current: string | null;
  errors?: FieldError[];
  /** 送った値（誤りがあったときに入力欄に戻す） */
  phone?: string | undefined;
}): Html {
  return html`
<h1>電話番号の登録・変更</h1>
<p>ご連絡に使う携帯電話番号を入力してください。${v.current ? `今の電話番号は ${v.current} です。` : ""}</p>
${errorSummary(v.errors ?? [])}
<form method="post" action="/phone/change" class="stack" novalidate>
${textField(FIELDS.phone, v.phone, v.errors)}
<button type="submit" class="btn">${v.current ? "変更する" : "登録する"}</button>
</form>
<p><a href="/mypage">戻る</a></p>`;
}

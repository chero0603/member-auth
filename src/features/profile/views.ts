import { html } from "hono/html";
import {
  errorList,
  type Html,
  kanaFields,
  type KanaValues,
  nameFields,
  type NameValues,
} from "../../http/views/layout.ts";

export function profileBody(v: { values: NameValues & KanaValues; errors?: string[]; backHref: string }): Html {
  return html`
<h1>お名前の変更</h1>
${errorList(v.errors ?? [])}
<form method="post" action="/profile" class="stack">
${nameFields(v.values)}
${kanaFields(v.values)}
<button type="submit" class="btn">変更する</button>
</form>
<p><a href="${v.backHref}">戻る</a></p>`;
}

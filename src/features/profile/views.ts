import { html } from "hono/html";
import { alert, type Html, nameFields, type NameValues } from "../../http/views/layout.ts";

export function profileBody(v: { values: NameValues; error?: string | null; backHref: string }): Html {
  return html`
<h1>お名前の変更</h1>
${alert(v.error)}
<form method="post" action="/profile" class="stack">
${nameFields(v.values)}
<button type="submit" class="btn">変更する</button>
</form>
<p><a href="${v.backHref}">戻る</a></p>`;
}

import { html } from "hono/html";
import { alert, type Html } from "../../http/views/layout.ts";

export function phoneChangeBody(v: {
  /** 今の電話番号。未登録なら null */
  current: string | null;
  error?: string | null | undefined;
  /** 送った値（誤りがあったときに入力欄に戻す） */
  phone?: string | undefined;
}): Html {
  return html`
<h1>電話番号の登録・変更</h1>
<p>ご連絡に使う携帯電話番号を入力してください。${v.current ? `今の電話番号は ${v.current} です。` : ""}</p>
${alert(v.error)}
<form method="post" action="/phone/change" class="stack">
<label for="phone">携帯電話番号</label>
<input id="phone" name="phone" type="tel" inputmode="tel" autocomplete="tel-national" placeholder="09012345678" required value="${v.phone ?? ""}">
<button type="submit" class="btn">${v.current ? "変更する" : "登録する"}</button>
</form>
<p><a href="/mypage">戻る</a></p>`;
}

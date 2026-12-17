import { html } from "hono/html";
import { FIELDS, type FieldError } from "../fields.ts";
import { textField } from "./fields.ts";
import { iconImage } from "./icon.ts";
import type { Html } from "./layout.ts";

export function publicFields(v: {
  username: string;
  iconKey?: string | null;
  draft?: boolean | undefined;
  removable?: boolean | undefined;
  errors: FieldError[];
}): Html {
  const error = v.errors.find((e) => e.field === "icon")?.message;
  return html`
<div class="photo">
<label for="icon">${v.draft ? html`<img class="icon" src="/signup/icon" alt="選んだ画像" width="80" height="80">` : iconImage(v.iconKey, 80)}</label>
<div class="field${error ? " field-invalid" : ""}">
<label class="choose-photo" for="icon">画像を選ぶ</label>
<p class="field-error" id="icon-error"${error ? "" : html` hidden`}>${error ?? ""}</p>
<button class="clear-choice" type="button" hidden>選択を取り消す</button>
<noscript>選択した画像は中央を切り抜きます。</noscript>
<input id="icon" name="icon" type="file" accept="image/jpeg,image/png,image/webp,image/gif" aria-describedby="icon-hint icon-error"${error ? html` aria-invalid="true"` : ""}>
${v.iconKey || v.draft || v.removable ? html`<label class="small"><input type="checkbox" name="removeIcon" value="1"> アイコンを未設定にする</label>` : ""}
</div></div>
<p class="hint" id="icon-hint">JPEG・PNG・WebP・GIF（10MB まで）。丸く切り抜き、撮影場所などの情報を消して保存します。</p>
<div class="cropper stack" data-cropper hidden>
<p class="hint" id="crop-help">画像をドラッグするか矢印キーで位置を、下のつまみか＋・−キーで大きさを決めます。</p>
<canvas class="crop-area" width="512" height="512" tabindex="0" aria-label="切り抜く範囲" aria-describedby="crop-help"></canvas>
<label for="icon-zoom">大きさ</label>
<input id="icon-zoom" type="range" min="1" max="4" step="0.01" value="1">
<p class="crop-result">仕上がり <canvas class="crop-preview" width="96" height="96" aria-label="仕上がり"></canvas></p>
</div>
${textField(FIELDS.username, v.username, v.errors)}
<span class="hint counter" data-count hidden></span>`;
}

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
import { iconImage } from "../../http/views/icon.ts";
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

export type PublicView = {
  username: string;
  /** アイコンの画像のキー。未設定なら null */
  iconKey: string | null;
  saved: boolean;
  /** 送ったときの誤り。アイコンの誤りは field が "icon" */
  errors?: FieldError[];
};

export function publicBody(v: PublicView): Html {
  const errors = v.errors ?? [];
  return html`<h1>公開プロフィール</h1>
${v.saved ? html`<p role="status">公開プロフィールを更新しました。</p>` : ""}
<p>ユーザーネームとアイコンの設定は任意です。ほかの会員に見せてもよい名前と画像を選んでください。</p>
${errorSummary(errors)}
<form method="post" action="/public-profile" class="stack" novalidate>
${textField(FIELDS.username, v.username, errors)}
<button class="btn" type="submit">保存する</button>
</form>
<form method="post" action="/public-profile/delete" class="stack"><button class="btn btn-plain" type="submit">ユーザーネームを削除</button></form>
${iconSection(v.iconKey, errors.find((e) => e.field === "icon")?.message ?? null)}
<p><a href="/mypage">マイページに戻る</a></p>`;
}

/**
 * アイコンの登録・変更・削除。画像を選ぶと、/assets/icon.js が丸い枠で位置と大きさを決める画面（data-cropper）を出す。
 * JavaScript が無いときは、選んだ画像をそのまま送り、サーバーが中央を正方形に切り抜く
 */
function iconSection(iconKey: string | null, error: string | null): Html {
  return html`<section class="stack">
<h2>アイコン</h2>
${iconImage(iconKey)}
<form method="post" action="/public-profile/icon" enctype="multipart/form-data" class="stack" novalidate data-icon-form>
<div class="field${error ? " field-invalid" : ""}">
<label for="icon">画像を選ぶ</label>
<p class="hint" id="icon-hint">JPEG・PNG・WebP・GIF の画像（10MB まで）。丸く切り抜いて、ほかの会員に見せます。撮影場所などの情報は消して保存します。</p>
<p class="field-error" id="icon-error"${error ? "" : html` hidden`}>${error ?? ""}</p>
<input id="icon" name="icon" type="file" accept="image/jpeg,image/png,image/webp,image/gif" aria-describedby="icon-hint icon-error"${error ? html` aria-invalid="true"` : ""}>
</div>
<div class="cropper stack" data-cropper hidden>
<p class="hint" id="crop-help">画像をドラッグするか矢印キーで位置を、下のつまみか＋・−キーで大きさを決めます。</p>
<canvas class="crop-area" width="512" height="512" tabindex="0" aria-label="切り抜く範囲" aria-describedby="crop-help"></canvas>
<label for="icon-zoom">大きさ</label>
<input id="icon-zoom" type="range" min="1" max="4" step="0.01" value="1">
<p class="crop-result">仕上がり <canvas class="crop-preview" width="96" height="96" aria-label="仕上がり"></canvas></p>
</div>
<button class="btn" type="submit">アイコンを登録する</button>
</form>
${iconKey ? html`<form method="post" action="/public-profile/icon/delete" class="stack"><button class="btn btn-plain" type="submit">アイコンを削除</button></form>` : ""}
</section>`;
}

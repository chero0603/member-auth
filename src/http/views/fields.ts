// 入力欄と、送ったときの誤りの一覧（GOV.UK Design System の形）。
// 欄ごとに ラベル・「必須」・ヒント・誤りの文・入力 の順に並べ、ヒントと誤りの文は aria-describedby で欄に結ぶ。
// 画面では /assets/form.js が欄を離れたときに同じ規則で整形して確かめる（src/domain/fields.ts、src/client/field-rules.client.js）
import { html } from "hono/html";
import { type ErrorHelp, type FieldError, FIELDS, type FieldSpec } from "../fields.ts";
import type { Html } from "./layout.ts";

const helpLink = (help: ErrorHelp) => html`${help.text}<a href="${help.href}">${help.label}</a>`;

/** 欄の決まりによって付ける入力の属性（自動入力・キーボードの種類・長さ・確認コードの見た目） */
const inputOptions = (spec: FieldSpec) =>
  html`${spec.autocomplete ? html` autocomplete="${spec.autocomplete}"` : ""}${spec.inputmode ? html` inputmode="${spec.inputmode}"` : ""}${spec.maxlength ? html` maxlength="${spec.maxlength}"` : ""}${spec.code ? html` class="code"` : ""}`;

/** 欄 1 つ。errors のうち、この欄のものを欄のそばに出す */
export function textField(spec: FieldSpec, value: string | undefined, errors: FieldError[] = []): Html {
  const found = errors.find((e) => e.field === spec.id);
  const error = found?.message ?? null;
  const { id } = spec;
  const required = spec.rule !== "username";
  return html`<div class="field${error ? " field-invalid" : ""}">
<label for="${id}">${spec.label}${required ? html`<span class="req">必須</span>` : ""}</label>
<p class="hint" id="${id}-hint">${spec.hint}</p>
<p class="field-error" id="${id}-error"${error ? "" : html` hidden`}>${error ?? ""}</p>
<input id="${id}" name="${id}" type="${spec.type ?? "text"}"${inputOptions(spec)} data-rule="${spec.rule}" data-label="${spec.label}"${required ? html` aria-required="true"` : ""} aria-describedby="${id}-hint ${id}-error"${error ? html` aria-invalid="true"` : ""} value="${value ?? ""}">
${found?.help ? html`<p class="field-help">${helpLink(found.help)}</p>` : ""}
</div>`;
}

/** 当サービスの確認コードを通したアドレスは送信欄にしない */
export const verifiedEmailField = (email: string) =>
  html`<dl class="field verified-email"><dt>メールアドレス<span class="tag">確認済み</span></dt><dd>${email}</dd></dl>`;

/** 送ったときの誤りの一覧。ページの上に出し、欄に結び付く誤りは、その欄へのリンクにする（/assets/form.js がフォーカスを移す） */
export function errorSummary(errors: FieldError[]): Html | string {
  if (!errors.length) return "";
  return html`<div class="error-summary" role="alert" tabindex="-1" data-error-summary>
<p class="error-summary-title">入力内容を確かめてください</p>
<ul>${errors.map((e) =>
    e.field
      ? html`<li><a href="#${e.field}">${e.message}</a></li>`
      : html`<li>${e.message}${e.help ? html` ${helpLink(e.help)}` : ""}</li>`,
  )}</ul>
</div>`;
}

export type NameValues = { familyName?: string; givenName?: string };
export type KanaValues = { familyNameKana?: string; givenNameKana?: string };

/** 姓・名を横に並べる */
export const nameFields = (v: NameValues, errors: FieldError[] = []) => html`<div class="pair">
${textField(FIELDS.familyName, v.familyName, errors)}
${textField(FIELDS.givenName, v.givenName, errors)}
</div>`;

/** セイ・メイを横に並べる（ひらがなで入力してもカタカナに直す。src/domain/kana.ts） */
export const kanaFields = (v: KanaValues, errors: FieldError[] = []) => html`<div class="pair">
${textField(FIELDS.familyNameKana, v.familyNameKana, errors)}
${textField(FIELDS.givenNameKana, v.givenNameKana, errors)}
</div>`;

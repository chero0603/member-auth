// 入力欄と、送ったときの誤りの一覧（GOV.UK Design System の形）。
// 欄ごとに ラベル・「必須」・ヒント・誤りの文・入力 の順に並べ、ヒントと誤りの文は aria-describedby で欄に結ぶ。
// 画面では /assets/form.js が欄を離れたときに同じ規則で整形して確かめる（src/domain/fields.ts、src/client/field-rules.client.js）
import { html } from "hono/html";
import { type FieldRule, fieldError } from "../../domain/fields.ts";
import type { Html } from "./layout.ts";

/** 送ったときの誤り。field は誤りのある欄の id（欄に結び付かない誤りは null） */
/** 誤りに添える案内のリンク（お問い合わせ先など）。text のあとに、label のリンクを続ける */
type ErrorHelp = { text: string; href: string; label: string };

export type FieldError = { field: string | null; message: string; help?: ErrorHelp | undefined };

const helpLink = (help: ErrorHelp) => html`${help.text}<a href="${help.href}">${help.label}</a>`;

export type FieldSpec = {
  id: string;
  label: string;
  rule: FieldRule;
  hint: string;
  type?: "text" | "email" | "tel";
  autocomplete?: string;
  inputmode?: "text" | "email" | "tel" | "numeric";
  maxlength?: number;
  /** 確認コードの欄（文字を広げて見やすくする） */
  code?: boolean;
};

const KANA_HINT = "ひらがなで入力しても、カタカナに直します";

/** 画面で使う欄の決まり（ラベル・ヒント・自動入力）。どのフォームでも同じ欄は同じ見た目にする */
export const FIELDS = {
  familyName: {
    id: "familyName",
    label: "姓",
    rule: "name",
    hint: "例：山田",
    autocomplete: "family-name",
    maxlength: 30,
  },
  givenName: {
    id: "givenName",
    label: "名",
    rule: "name",
    hint: "例：太郎",
    autocomplete: "given-name",
    maxlength: 30,
  },
  familyNameKana: {
    id: "familyNameKana",
    label: "セイ",
    rule: "kana",
    hint: `例：ヤマダ。${KANA_HINT}`,
    maxlength: 30,
  },
  givenNameKana: {
    id: "givenNameKana",
    label: "メイ",
    rule: "kana",
    hint: `例：タロウ。${KANA_HINT}`,
    maxlength: 30,
  },
  email: {
    id: "email",
    label: "メールアドレス",
    rule: "email",
    hint: "例：taro@example.com",
    type: "email",
    autocomplete: "email",
    inputmode: "email",
  },
  phone: {
    id: "phone",
    label: "携帯電話番号",
    rule: "phone",
    hint: "例：09012345678（ハイフンなしの11桁。入れても取り除きます）",
    type: "tel",
    autocomplete: "tel-national",
    inputmode: "tel",
  },
} satisfies Record<string, FieldSpec>;

/** 確認コードの欄（id は otp か emailOtp） */
export const codeField = (id: string, label = "確認コード"): FieldSpec => ({
  id,
  label,
  rule: "code",
  hint: "メールに届いた6桁の数字",
  autocomplete: "one-time-code",
  inputmode: "numeric",
  maxlength: 12,
  code: true,
});

/** 欄に結び付く誤り（message が null なら誤りなし） */
export const errorOn = (field: string, message: string | null): FieldError[] => (message ? [{ field, message }] : []);

/** 欄に結び付かない誤り（送信の失敗など。message が null なら誤りなし） */
export const pageError = (message: string | null): FieldError[] => (message ? [{ field: null, message }] : []);

/** 送られた値を、欄の決まりで確かめる。誤りのある欄だけを返す */
export const checkFields = (specs: FieldSpec[], values: Record<string, string>): FieldError[] =>
  specs.flatMap((s) => {
    const message = fieldError(s.rule, s.label, values[s.id]);
    return message ? [{ field: s.id, message }] : [];
  });

/** 欄の決まりによって付ける入力の属性（自動入力・キーボードの種類・長さ・確認コードの見た目） */
const inputOptions = (spec: FieldSpec) =>
  html`${spec.autocomplete ? html` autocomplete="${spec.autocomplete}"` : ""}${spec.inputmode ? html` inputmode="${spec.inputmode}"` : ""}${spec.maxlength ? html` maxlength="${spec.maxlength}"` : ""}${spec.code ? html` class="code"` : ""}`;

/** 欄 1 つ。errors のうち、この欄のものを欄のそばに出す */
export function textField(spec: FieldSpec, value: string | undefined, errors: FieldError[] = []): Html {
  const found = errors.find((e) => e.field === spec.id);
  const error = found?.message ?? null;
  const { id } = spec;
  return html`<div class="field${error ? " field-invalid" : ""}">
<label for="${id}">${spec.label}<span class="req">必須</span></label>
<p class="hint" id="${id}-hint">${spec.hint}</p>
<p class="field-error" id="${id}-error"${error ? "" : html` hidden`}>${error ?? ""}</p>
<input id="${id}" name="${id}" type="${spec.type ?? "text"}"${inputOptions(spec)} data-rule="${spec.rule}" data-label="${spec.label}" aria-required="true" aria-describedby="${id}-hint ${id}-error"${error ? html` aria-invalid="true"` : ""} value="${value ?? ""}">
${found?.help ? html`<p class="field-help">${helpLink(found.help)}</p>` : ""}
</div>`;
}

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

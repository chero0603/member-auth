// 会員登録の画面。どの方法で登録しても、この2画面で必須の情報をそろえる。
//   1. 入力: 足りない項目だけを1画面で入力（Google のお名前は下書きとして入れておく）
//   2. 確認: メールアドレスを登録するときだけ、メールに届いたコードを入力
import { html } from "hono/html";
import {
  codeField,
  errorSummary,
  type FieldError,
  FIELDS,
  kanaFields,
  type KanaValues,
  nameFields,
  type NameValues,
  textField,
} from "../../http/views/fields.ts";
import { alert, type Html, mailHelp, postButton, resendButton } from "../../http/views/layout.ts";

export type RegisterView = {
  /** 入力が必要な項目（false なら登録済み） */
  needName: boolean;
  needKana: boolean;
  needEmail: boolean;
  needPhone: boolean;
  values: NameValues & KanaValues & { email?: string | undefined; phone?: string | undefined };
  /** 登録済みの項目の表示（確認済みのメールアドレス・登録している電話番号） */
  verifiedEmail?: string | null;
  registeredPhone?: string | null;
  /** お名前を Google から下書きしたか */
  prefilled?: boolean;
  errors?: FieldError[];
  /** 作ったばかりの会員情報なら「登録をやめる」を出す */
  canCancel: boolean;
};

export function registerBody(v: RegisterView): Html {
  const sendsCode = v.needEmail;
  const errors = v.errors ?? [];
  return html`
<h1>会員情報の登録</h1>
<p>あと少しで登録が完了します。${sendsCode ? "入力したメールアドレスに、確認コードを送ります。" : ""}</p>
${errorSummary(errors)}
<form method="post" action="/onboarding" class="stack" novalidate>
${v.needName ? html`${v.prefilled ? html`<p class="hint">Google に登録されたお名前を入れています。違う場合は直してください。</p>` : ""}${nameFields(v.values, errors)}` : ""}
${v.needKana ? kanaFields(v.values, errors) : ""}
${
  v.needEmail
    ? textField(FIELDS.email, v.values.email, errors)
    : v.verifiedEmail
      ? html`<p class="sub">メールアドレス：${v.verifiedEmail}（確認済み）</p>`
      : ""
}
${
  v.needPhone
    ? textField(FIELDS.phone, v.values.phone, errors)
    : v.registeredPhone
      ? html`<p class="sub">電話番号：${v.registeredPhone}</p>`
      : ""
}
<button type="submit" class="btn">${sendsCode ? "確認コードを送る" : "登録する"}</button>
</form>
${registerFooter(v.canCancel)}`;
}

const registerFooter = (canCancel: boolean) => html`
<div class="stack">
${canCancel ? postButton("/onboarding/cancel", "登録をやめる", "btn btn-plain") : ""}
${postButton("/logout", "ログアウト", "btn btn-plain")}
</div>`;

export type RegisterVerifyView = {
  /** 確認待ちのメールアドレス（伏せ字） */
  email: string;
  /** 再送できるまでの秒数 */
  emailWait: number;
  errors?: FieldError[];
  notice?: string | null;
  /** 誤りがあるときに欄へ戻す、送ったコード（整形したもの） */
  emailOtp?: string;
  canCancel: boolean;
};

export function registerVerifyBody(v: RegisterVerifyView): Html {
  return html`
<h1>確認コードの入力</h1>
<p>${v.email} に6桁のコードを送りました。5分以内に入力してください。</p>
${errorSummary(v.errors ?? [])}${alert(v.notice, "info")}
<form method="post" action="/onboarding/verify" class="stack" novalidate>
${textField(codeField("emailOtp", "メールのコード"), v.emailOtp ?? "", v.errors)}
<button type="submit" class="btn">確認する</button>
</form>
${resendButton("/onboarding/resend", "メールのコードを再送する", v.emailWait)}
${mailHelp()}
<p><a href="/onboarding">入力した内容を直す</a></p>
${registerFooter(v.canCancel)}`;
}

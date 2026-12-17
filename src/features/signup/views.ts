// 新規登録の画面（本人を確かめたあと、会員を作る前）。
//   1. 入力（/signup）: お名前・セイ・メイ・電話番号。確かめたメールアドレスが無ければ（LINE など）メールアドレスも
//   2. 確認コード（/signup/verify）: 入力したメールアドレスに届いたコード（メールアドレスを入力したときだけ）
import { publicFields } from "../../http/views/public-profile.ts";
import { html } from "hono/html";
import { codeField, type FieldError, FIELDS } from "../../http/fields.ts";
import {
  errorSummary,
  kanaFields,
  type KanaValues,
  nameFields,
  type NameValues,
  textField,
} from "../../http/views/fields.ts";
import { alert, type Html, mailHelp, postButton, resendButton } from "../../http/views/layout.ts";

export type SignUpView = {
  /** 本人を確かめたメールアドレス。無ければ入力してもらう */
  verifiedEmail: string | null;
  values: NameValues & KanaValues & { email?: string | undefined; phone?: string | undefined };
  username: string;
  iconVersion: string | undefined;
  /** アイコンを取り込む LINE・Google（画像を受け取れなかったときは null） */
  iconFrom: "LINE" | "Google" | null;
  /** お名前を Google から下書きしたか */
  prefilled?: boolean;
  errors?: FieldError[];
};

const cancelButton = () => html`
<div class="stack">
${postButton("/signup/cancel", "登録をやめる", "btn btn-plain")}
</div>`;

export function signUpBody(v: SignUpView): Html {
  const errors = v.errors ?? [];
  const sendsCode = !v.verifiedEmail;
  return html`
<h1>会員情報の登録</h1>
<p>あと少しで登録が完了します。${sendsCode ? "入力したメールアドレスに、確認コードを送ります。" : "お名前と電話番号を入力してください。"}</p>
${errorSummary(errors)}
<form method="post" action="/signup" class="stack" enctype="multipart/form-data" data-icon-form novalidate>
<section class="stack editor">
${v.iconVersion ? html`<input type="hidden" name="iconVersion" value="${v.iconVersion}">` : ""}
<h2>公開プロフィール <span class="tag">任意</span></h2>
${v.iconFrom ? html`<p>${v.iconFrom} のアイコンを使います。ほかの会員に見えます。あとで変更・削除できます。</p>` : html`<p class="hint">ほかの会員に表示されます。あとから変更・削除できます。</p>`}
${publicFields({ username: v.username, draft: !!v.iconVersion, removable: !!v.iconFrom, errors })}
</section>
<h2>会員情報</h2>
${v.prefilled ? html`<p class="hint">Google に登録されたお名前を入れています。違う場合は直してください。</p>` : ""}
${nameFields(v.values, errors)}
${kanaFields(v.values, errors)}
${v.verifiedEmail ? html`<p class="sub">メールアドレス：${v.verifiedEmail}（確認済み）</p>` : textField(FIELDS.email, v.values.email, errors)}
${textField(FIELDS.phone, v.values.phone, errors)}
<button type="submit" class="btn">${sendsCode ? "確認コードを送る" : "登録する"}</button>
</form>
${cancelButton()}`;
}

export type SignUpVerifyView = {
  /** コードを送ったメールアドレス（伏せ字） */
  email: string;
  /** 再送できるまでの秒数 */
  emailWait: number;
  errors?: FieldError[];
  notice?: string | null;
  /** 誤りがあるときに欄へ戻す、送ったコード（整形したもの） */
  otp?: string;
};

export function signUpVerifyBody(v: SignUpVerifyView): Html {
  return html`
<h1>確認コードの入力</h1>
<p>${v.email} に6桁のコードを送りました。5分以内に入力してください。</p>
${errorSummary(v.errors ?? [])}${alert(v.notice, "info")}
<form method="post" action="/signup/verify" class="stack" novalidate>
${textField(codeField("otp"), v.otp ?? "", v.errors)}
<button type="submit" class="btn">確認する</button>
</form>
${resendButton("/signup/resend", "コードを再送する", v.emailWait)}
${mailHelp()}
<p><a href="/signup">入力した内容を直す</a></p>
${cancelButton()}`;
}

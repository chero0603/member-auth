// 会員登録の画面。どの方法で登録しても、この2画面で必須の情報をそろえる。
//   1. 入力: 足りない項目だけを1画面で入力（Google のお名前は下書きとして入れておく）
//   2. 確認: メールと SMS に届いたコードを1画面でまとめて入力
import { html } from "hono/html";
import {
  alert,
  type Html,
  mailHelp,
  nameFields,
  type NameValues,
  postButton,
  resendButton,
  smsHelp,
} from "../../http/views/layout.ts";

/** 入力の誤りをまとめて出す */
const errorList = (errors: string[]) =>
  errors.length
    ? html`<div class="alert error" role="alert"><ul>${errors.map((e) => html`<li>${e}</li>`)}</ul></div>`
    : "";

export type RegisterView = {
  /** 入力が必要な項目（false なら登録済み） */
  needName: boolean;
  needEmail: boolean;
  needPhone: boolean;
  values: NameValues & { email?: string | undefined; phone?: string | undefined };
  /** 登録済みの項目の表示（確認済みのメールアドレス・電話番号） */
  verifiedEmail?: string | null;
  verifiedPhone?: string | null;
  /** お名前を Google から下書きしたか */
  prefilled?: boolean;
  errors?: string[];
  /** 作ったばかりの会員情報なら「登録をやめる」を出す */
  canCancel: boolean;
};

export function registerBody(v: RegisterView): Html {
  const sendsCode = v.needEmail || v.needPhone;
  return html`
<h1>会員情報の登録</h1>
<p>あと少しで登録が完了します。${sendsCode ? "入力したメールアドレス・電話番号に、確認コードを送ります。" : ""}</p>
${errorList(v.errors ?? [])}
<form method="post" action="/onboarding" class="stack">
${v.needName ? html`${v.prefilled ? html`<p class="hint">Google に登録されたお名前を入れています。違う場合は直してください。</p>` : ""}${nameFields(v.values)}` : ""}
${
  v.needEmail
    ? html`<label for="email">メールアドレス</label>
<input id="email" name="email" type="email" inputmode="email" autocomplete="email" required value="${v.values.email ?? ""}">`
    : v.verifiedEmail
      ? html`<p class="sub">メールアドレス：${v.verifiedEmail}（確認済み）</p>`
      : ""
}
${
  v.needPhone
    ? html`<label for="phone">携帯電話番号</label>
<input id="phone" name="phone" type="tel" inputmode="tel" autocomplete="tel-national" placeholder="090-1234-5678" required value="${v.values.phone ?? ""}">`
    : v.verifiedPhone
      ? html`<p class="sub">電話番号：${v.verifiedPhone}（確認済み）</p>`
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
  /** 確認待ちの送り先（伏せ字）。null なら確認済み */
  email: string | null;
  phone: string | null;
  /** 再送できるまでの秒数 */
  emailWait: number;
  phoneWait: number;
  /** 電話番号が別の会員情報に登録されている */
  phoneTaken?: boolean | undefined;
  errors?: string[];
  notice?: string | null;
  canCancel: boolean;
};

export function registerVerifyBody(v: RegisterVerifyView): Html {
  const codeInput = (id: string, label: string) => html`
<label for="${id}">${label}</label>
<input id="${id}" name="${id}" type="text" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" required class="code">`;
  return html`
<h1>確認コードの入力</h1>
<p>${[v.email && "メール", v.phone && "SMS"].filter(Boolean).join("と")}で6桁のコードを送りました。5分以内に入力してください。</p>
${errorList(v.errors ?? [])}${alert(v.notice, "info")}
${
  v.phoneTaken
    ? html`<p class="alert warn">この電話番号は、別の会員情報に登録されています。確認すると、そちらの会員情報からは外れます。以前に会員登録したことがある場合は、「登録をやめる」を押して、以前の方法でログインしてください。</p>`
    : ""
}
<form method="post" action="/onboarding/verify" class="stack">
${v.email ? codeInput("emailOtp", `メール（${v.email}）のコード`) : ""}
${v.phone ? codeInput("smsOtp", `SMS（${v.phone}）のコード`) : ""}
<button type="submit" class="btn">確認する</button>
</form>
<div class="stack">
${v.email ? resendButton("/onboarding/resend", "メールのコードを再送する", v.emailWait, { target: "email" }) : ""}
${v.phone ? resendButton("/onboarding/resend", "SMS のコードを再送する", v.phoneWait, { target: "phone" }) : ""}
</div>
${v.email ? mailHelp() : ""}${v.phone ? smsHelp() : ""}
<p><a href="/onboarding">入力した内容を直す</a></p>
${registerFooter(v.canCancel)}`;
}

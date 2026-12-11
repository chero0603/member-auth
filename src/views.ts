// 画面の HTML。html`` は埋め込む値を自動でエスケープする。
import { html, raw } from "hono/html";
import type { HtmlEscapedString } from "hono/utils/html";

type Html = HtmlEscapedString | Promise<HtmlEscapedString>;

export type Page = {
  title: string;
  app: string;
  body: Html;
  passkeyScript?: boolean | undefined;
  turnstile?: boolean | undefined;
  resendScript?: boolean | undefined;
};

export function layout({ title, app, body, passkeyScript, turnstile, resendScript }: Page): Html {
  return html`<!doctype html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="strict-origin-when-cross-origin">
<title>${title}｜${app}</title>
<link rel="stylesheet" href="/assets/app.css">
${passkeyScript ? raw('<script src="/assets/passkey.js" defer></script>') : ""}
${resendScript ? raw('<script src="/assets/resend.js" defer></script>') : ""}
${turnstile ? raw('<script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer></script>') : ""}
</head>
<body>
<main>
<p class="app">${app}</p>
${body}
</main>
</body>
</html>`;
}

const alert = (text?: string | null, kind: "error" | "info" = "error") =>
  text ? html`<p class="alert ${kind}" role="${kind === "error" ? "alert" : "status"}">${text}</p>` : "";

const postButton = (action: string, label: string, cls = "btn", hidden: Record<string, string> = {}) => html`
<form method="post" action="${action}">
${Object.entries(hidden).map(([k, v]) => html`<input type="hidden" name="${k}" value="${v}">`)}
<button type="submit" class="${cls}">${label}</button>
</form>`;

/**
 * コードの再送ボタン。wait 秒たつまでは押せないようにし、残り時間を出す（/assets/resend.js）。
 * JavaScript が動かないときは押せるままにし、早すぎればサーバーが「前のコードが使える」と案内する
 */
const resendButton = (action: string, label: string, wait: number, hidden: Record<string, string> = {}) => html`
<form method="post" action="${action}">
${Object.entries(hidden).map(([k, v]) => html`<input type="hidden" name="${k}" value="${v}">`)}
<button type="submit" class="btn btn-plain"${wait > 0 ? html` data-wait="${wait}"` : ""}>${label}</button>
</form>`;

const passkeyButton = (mode: "login" | "reauth", next: string, label: string) => html`
<div class="passkey" data-passkey="${mode}" data-next="${next}" hidden>
<button type="button" class="btn btn-passkey">${label}</button>
<p class="hint">パスキーを使います。スマホの顔認証・指紋認証・画面ロックで確認します。</p>
<p class="passkey-status alert error" role="alert" hidden></p>
</div>`;

// ---------- ログイン ----------

export type LoginView = {
  line: boolean;
  google: boolean;
  email: boolean;
  phone: boolean;
  error?: string | null;
  notice?: string | null;
  termsUrl?: string | undefined;
  privacyUrl?: string | undefined;
};

export function loginBody(v: LoginView): Html {
  return html`
<h1>ログイン・会員登録</h1>
<p>${[v.line && "LINE", v.google && "Google", v.email && "メールアドレス"].filter(Boolean).join("・")}でログインできます。<br>初めての方は、そのまま会員登録になります。</p>
${v.phone ? html`<p class="small">電話番号でのログインは、会員登録の済んだ方が使えます。スマホを買い替えても、同じ電話番号ならログインできます。</p>` : ""}
${alert(v.error)}${alert(v.notice, "info")}
<div class="stack">
${passkeyButton("login", "/mypage", "顔・指紋でログイン")}
${v.line ? postButton("/login/line", "LINEでログイン", "btn btn-line") : ""}
${v.google ? postButton("/login/google", "Googleでログイン", "btn btn-google") : ""}
${v.email ? html`<a class="btn btn-plain" href="/login/email">メールアドレスでログイン</a>` : ""}
${v.phone ? html`<a class="btn btn-plain" href="/login/phone">電話番号（SMS）でログイン</a>` : ""}
${!v.line && !v.google && !v.email ? html`<p class="alert error">ログイン方法が設定されていません（管理者向け：README の手順で認証情報を登録してください）。</p>` : ""}
</div>
${
  v.termsUrl || v.privacyUrl
    ? html`<p class="small">ログインすると、${v.termsUrl ? html`<a href="${v.termsUrl}">利用規約</a>` : ""}${v.termsUrl && v.privacyUrl ? "と" : ""}${v.privacyUrl ? html`<a href="${v.privacyUrl}">プライバシーポリシー</a>` : ""}に同意したものとみなします。</p>`
    : ""
}`;
}

export function emailEntryBody(v: {
  error?: string | null | undefined;
  email?: string | undefined;
  turnstileSiteKey?: string | undefined;
  action?: string;
  heading?: string;
}): Html {
  return html`
<h1>${v.heading ?? "メールアドレスでログイン"}</h1>
<p>入力したメールアドレスに、6桁のログインコードを送ります。パスワードは使いません。</p>
${alert(v.error)}
<form method="post" action="${v.action ?? "/login/email"}" class="stack">
<label for="email">メールアドレス</label>
<input id="email" name="email" type="email" inputmode="email" autocomplete="email" required value="${v.email ?? ""}">
${v.turnstileSiteKey ? html`<div class="cf-turnstile" data-sitekey="${v.turnstileSiteKey}" data-language="ja"></div>` : ""}
<button type="submit" class="btn">コードを送る</button>
</form>
${mailHelp()}
<p><a href="/">ログイン画面に戻る</a></p>`;
}

const mailHelp = () => html`
<details class="help">
<summary>メールが届かないとき</summary>
<p>迷惑メールフォルダを確認してください。携帯電話会社のメール（docomo・au・SoftBank など）を使っている場合は、受信設定でドメインの受信を許可してください。</p>
</details>`;

const smsHelp = () => html`
<details class="help">
<summary>SMS が届かないとき</summary>
<p>電話番号を確かめてください。SMS を受け取れるのは、携帯電話（070・080・090）の番号だけです。迷惑メッセージのフィルターや、「海外からの SMS を受け取らない」設定も確認してください。</p>
</details>`;

export function phoneEntryBody(v: {
  heading: string;
  lead: string;
  action: string;
  backHref: string;
  error?: string | null | undefined;
  phone?: string | undefined;
  turnstileSiteKey?: string | undefined;
}): Html {
  return html`
<h1>${v.heading}</h1>
<p>${v.lead}</p>
${alert(v.error)}
<form method="post" action="${v.action}" class="stack">
<label for="phone">携帯電話番号</label>
<input id="phone" name="phone" type="tel" inputmode="tel" autocomplete="tel-national" placeholder="090-1234-5678" required value="${v.phone ?? ""}">
${v.turnstileSiteKey ? html`<div class="cf-turnstile" data-sitekey="${v.turnstileSiteKey}" data-language="ja"></div>` : ""}
<button type="submit" class="btn">SMS でコードを送る</button>
</form>
${smsHelp()}
<p><a href="${v.backHref}">戻る</a></p>`;
}

export function codeBody(v: {
  heading: string;
  /** 送り先（伏せ字にしたメールアドレスか電話番号） */
  destination: string;
  channel?: "email" | "sms";
  action: string;
  resendAction: string;
  /** 再送できるまでの秒数 */
  resendWait?: number;
  error?: string | null | undefined;
  notice?: string | null | undefined;
  backHref: string;
}): Html {
  return html`
<h1>${v.heading}</h1>
<p>${v.destination} に${v.channel === "sms" ? "SMS で" : ""}6桁のコードを送りました。5分以内に入力してください。</p>
${alert(v.error)}${alert(v.notice, "info")}
<form method="post" action="${v.action}" class="stack">
<label for="otp">確認コード（6桁）</label>
<input id="otp" name="otp" type="text" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" required class="code">
<button type="submit" class="btn">確認する</button>
</form>
${resendButton(v.resendAction, "コードを再送する", v.resendWait ?? 0)}
${v.channel === "sms" ? smsHelp() : mailHelp()}
<p><a href="${v.backHref}">戻る</a></p>`;
}

// ---------- 会員登録（お名前・メールアドレス・電話番号） ----------
//
// どの方法で登録しても、この2画面で必須の情報をそろえる。
//   1. 入力: 足りない項目だけを1画面で入力（Google のお名前は下書きとして入れておく）
//   2. 確認: メールと SMS に届いたコードを1画面でまとめて入力

export type NameValues = { familyName?: string; givenName?: string };

const nameFields = (v: NameValues) => html`
<div class="pair">
<div><label for="familyName">姓</label>
<input id="familyName" name="familyName" type="text" autocomplete="family-name" maxlength="30" required value="${v.familyName ?? ""}"></div>
<div><label for="givenName">名</label>
<input id="givenName" name="givenName" type="text" autocomplete="given-name" maxlength="30" required value="${v.givenName ?? ""}"></div>
</div>`;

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

// ---------- マイページ ----------

export type MethodRow = {
  name: string;
  status: string;
  action?: { href: string; label: string; danger?: boolean } | undefined;
};
type PasskeyRow = { id: string; name: string; createdAt: string; singleDevice: boolean };
type SessionRow = { label: string; lastUsed: string; current: boolean };
type NewDeviceRow = { label: string; when: string };

export type MypageView = {
  name: string;
  email: string | null;
  phone: string | null;
  createdAt: string;
  methods: MethodRow[];
  passkeys: PasskeyRow[];
  canAddPasskey: boolean;
  sessions: SessionRow[];
  newDevices: NewDeviceRow[];
  notice?: string | null;
  error?: string | null;
};

export function mypageBody(v: MypageView): Html {
  return html`
<h1>マイページ</h1>
${alert(v.error)}${alert(v.notice, "info")}
${
  v.newDevices.length
    ? html`<section class="alert warn" role="status">
<h2>新しい端末からのログイン</h2>
<ul>${v.newDevices.map((d) => html`<li>${d.when}　${d.label}</li>`)}</ul>
<p>心当たりがなければ「ほかの端末をログアウト」を押し、LINE・Googleのパスワードも変更してください。</p>
${postButton("/sessions/revoke-others", "ほかの端末をログアウト", "btn btn-danger")}
</section>`
    : ""
}

<section>
<h2>お客さま情報</h2>
<dl>
<dt>お名前</dt><dd>${v.name || "未設定"}</dd>
<dt>メールアドレス</dt><dd>${v.email ?? "未登録"}</dd>
<dt>電話番号</dt><dd>${v.phone ?? "未登録"}</dd>
<dt>登録日</dt><dd>${v.createdAt}</dd>
</dl>
<a class="btn btn-small" href="/profile">お名前を変更</a>
</section>

<section>
<h2>ログイン方法</h2>
<ul class="rows">
${v.methods.map(
  (m) => html`<li><div><strong>${m.name}</strong><br><span class="sub">${m.status}</span></div>
${m.action ? html`<a class="btn btn-small${m.action.danger ? " btn-danger-outline" : ""}" href="${m.action.href}">${m.action.label}</a>` : ""}</li>`,
)}
${v.passkeys.map(
  (
    p,
  ) => html`<li><div><strong>顔・指紋（パスキー）</strong><br><span class="sub">${p.name}・${p.createdAt}登録${p.singleDevice ? "・この端末だけに保存" : ""}</span></div>
<a class="btn btn-small btn-danger-outline" href="/passkeys/${p.id}/delete">削除</a></li>`,
)}
</ul>
${v.canAddPasskey ? html`<a class="btn" href="/passkeys/add">顔・指紋でログインできるようにする</a>` : ""}
</section>

<section>
<h2>ログイン中の端末</h2>
<ul class="rows">
${v.sessions.map(
  (s) =>
    html`<li><div><strong>${s.label}</strong>${s.current ? html`<span class="tag">この端末</span>` : ""}<br><span class="sub">最終利用 ${s.lastUsed}</span></div></li>`,
)}
</ul>
${v.sessions.length > 1 ? postButton("/sessions/revoke-others", "ほかの端末をログアウト", "btn btn-plain") : ""}
</section>

<div class="stack">
${postButton("/logout", "ログアウト", "btn btn-plain")}
</div>
<p class="small"><a href="/account/delete">退会する</a></p>`;
}

// ---------- 確認・本人確認 ----------

export function confirmBody(v: {
  heading: string;
  lines: string[];
  action: string;
  button: string;
  danger?: boolean;
  error?: string | null;
}): Html {
  return html`
<h1>${v.heading}</h1>
${alert(v.error)}
${v.lines.map((l) => html`<p>${l}</p>`)}
<div class="stack">
${postButton(v.action, v.button, v.danger ? "btn btn-danger" : "btn")}
<a class="btn btn-plain" href="/mypage">やめる</a>
</div>`;
}

export function reauthBody(v: {
  purpose: string;
  passkey: boolean;
  line: boolean;
  google: boolean;
  email: string | null;
  /** 伏せ字にした電話番号（SMS で確認できるとき） */
  phone: string | null;
  error?: string | null;
}): Html {
  return html`
<h1>本人確認</h1>
<p>「${v.purpose}」の前に、本人確認のためもう一度ログインしてください。</p>
${alert(v.error)}
<div class="stack">
${v.passkey ? passkeyButton("reauth", "/reauth/done", "顔・指紋で確認") : ""}
${v.line ? postButton("/reauth/line", "LINEで確認", "btn btn-line") : ""}
${v.google ? postButton("/reauth/google", "Googleで確認", "btn btn-google") : ""}
${v.email ? postButton("/reauth/email", `メール（${v.email}）にコードを送る`, "btn btn-plain") : ""}
${v.phone ? postButton("/reauth/phone", `SMS（${v.phone}）にコードを送る`, "btn btn-plain") : ""}
<a class="btn btn-plain" href="/reauth/cancel">やめる</a>
</div>`;
}

export function passkeyAddBody(label: string): Html {
  return html`
<h1>顔・指紋でログインできるようにする</h1>
<p>この端末にパスキーを保存します。次回から、ログイン画面の「顔・指紋でログイン」でログインできます。</p>
<p class="small">iCloudキーチェーンやGoogleパスワードマネージャーを使っていれば、同じアカウントのほかの端末でも使えます。</p>
<div class="passkey" data-passkey="register" data-next="/mypage?done=passkey" data-name="${label}">
<button type="button" class="btn btn-passkey" hidden>この端末に保存する</button>
<p class="passkey-status alert error" role="alert" hidden></p>
<noscript><p class="alert error">この機能はJavaScriptが有効なブラウザでだけ使えます。</p></noscript>
<p class="passkey-unsupported alert error" hidden>この端末・ブラウザはパスキーに対応していません。LINEアプリ内で開いている場合は、SafariやChromeで開き直してください。</p>
</div>
<p><a href="/mypage">マイページに戻る</a></p>`;
}

export function messageBody(v: { heading: string; text: string; href: string; link: string }): Html {
  return html`
<h1>${v.heading}</h1>
<p>${v.text}</p>
<a class="btn" href="${v.href}">${v.link}</a>`;
}

export const CSS = `
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{margin:0;font-family:system-ui,-apple-system,"Hiragino Sans","Noto Sans JP",sans-serif;font-size:18px;line-height:1.7;color:#1a1a1a;background:#f6f6f4}
main{max-width:560px;margin:0 auto;padding:24px 20px 64px}
.app{margin:0 0 8px;color:#555;font-size:16px}
h1{font-size:26px;line-height:1.4;margin:0 0 16px}
h2{font-size:20px;margin:0 0 12px}
section{background:#fff;border-radius:12px;padding:20px;margin:24px 0}
a{color:#0b57d0}
form{margin:0}
.stack{display:flex;flex-direction:column;gap:16px;margin:24px 0}
.btn{display:flex;align-items:center;justify-content:center;width:100%;min-height:60px;padding:12px 20px;border:2px solid transparent;border-radius:12px;font-size:20px;font-weight:700;text-decoration:none;cursor:pointer;background:#1a1a1a;color:#fff;font-family:inherit}
.btn-line{background:#06C755;color:#fff}
.btn-google{background:#fff;color:#1f1f1f;border-color:#747775}
.btn-plain{background:#fff;color:#1a1a1a;border-color:#1a1a1a}
.btn:disabled{opacity:.55;cursor:default}
.resend-wait{margin:6px 0 0;text-align:center}
.btn-passkey{background:#0b57d0;color:#fff}
.btn-danger{background:#b3261e;color:#fff}
.btn-small{width:auto;min-height:48px;font-size:18px;padding:8px 16px;background:#fff;color:#1a1a1a;border-color:#1a1a1a;flex:none}
.btn-danger-outline{color:#b3261e;border-color:#b3261e}
label{font-weight:700}
input[type=email],input[type=text],input[type=tel]{width:100%;min-height:60px;font-size:20px;padding:12px 16px;border:2px solid #747775;border-radius:12px;font-family:inherit}
input.code{letter-spacing:.4em;font-size:28px;text-align:center}
.alert{padding:12px 16px;border-radius:12px;margin:16px 0}
.alert.error{background:#fce8e6;color:#8c1d18}
.alert.info{background:#e7f0fe;color:#0b3d91}
.alert.warn{background:#fff4e5;color:#5f3b00}
.alert ul{margin:0 0 8px;padding-left:20px}
.hint,.small,.sub{font-size:15px;color:#555}
.rows{list-style:none;margin:0 0 16px;padding:0}
.rows li{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:12px 0;border-bottom:1px solid #e5e5e5}
.rows li>div{min-width:0;overflow-wrap:anywhere}
dd,.alert,p{overflow-wrap:anywhere}
.rows li:last-child{border-bottom:0}
.tag{display:inline-block;margin-left:8px;padding:0 8px;border-radius:999px;background:#e7f0fe;color:#0b3d91;font-size:14px}
dl{margin:0}dt{font-size:15px;color:#555}dd{margin:0 0 12px}
.help{margin:16px 0;font-size:16px}
.pair{display:flex;gap:12px}.pair>div{flex:1;min-width:0;display:flex;flex-direction:column;gap:8px}
.stack>p.hint,.stack>p.sub{margin:-8px 0 0}
[hidden]{display:none!important}
`;

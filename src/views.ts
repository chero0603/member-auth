// 画面の HTML。html`` は埋め込む値を自動でエスケープする。
import { html, raw } from "hono/html";
import type { HtmlEscapedString } from "hono/utils/html";

type Html = HtmlEscapedString | Promise<HtmlEscapedString>;

export type Page = { title: string; app: string; body: Html; passkeyScript?: boolean; turnstile?: boolean };

export function layout({ title, app, body, passkeyScript, turnstile }: Page): Html {
  return html`<!doctype html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="strict-origin-when-cross-origin">
<title>${title}｜${app}</title>
<link rel="stylesheet" href="/assets/app.css">
${passkeyScript ? raw('<script src="/assets/passkey.js" defer></script>') : ""}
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
  error?: string | null;
  notice?: string | null;
  termsUrl?: string;
  privacyUrl?: string;
};

export function loginBody(v: LoginView): Html {
  return html`
<h1>ログイン・会員登録</h1>
<p>${[v.line && "LINE", v.google && "Google", v.email && "メールアドレス"].filter(Boolean).join("・")}でログインできます。<br>初めての方は、そのまま会員登録になります。</p>
${alert(v.error)}${alert(v.notice, "info")}
<div class="stack">
${passkeyButton("login", "/mypage", "顔・指紋でログイン")}
${v.line ? postButton("/login/line", "LINEでログイン", "btn btn-line") : ""}
${v.google ? postButton("/login/google", "Googleでログイン", "btn btn-google") : ""}
${v.email ? html`<a class="btn btn-plain" href="/login/email">メールアドレスでログイン</a>` : ""}
${!v.line && !v.google && !v.email ? html`<p class="alert error">ログイン方法が設定されていません（管理者向け：README の手順で認証情報を登録してください）。</p>` : ""}
</div>
${v.termsUrl || v.privacyUrl
  ? html`<p class="small">ログインすると、${v.termsUrl ? html`<a href="${v.termsUrl}">利用規約</a>` : ""}${v.termsUrl && v.privacyUrl ? "と" : ""}${v.privacyUrl ? html`<a href="${v.privacyUrl}">プライバシーポリシー</a>` : ""}に同意したものとみなします。</p>`
  : ""}`;
}

export function emailEntryBody(v: { error?: string | null; email?: string; turnstileSiteKey?: string; action?: string; heading?: string }): Html {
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

export function codeBody(v: {
  heading: string;
  maskedEmail: string;
  action: string;
  resendAction: string;
  error?: string | null;
  notice?: string | null;
  backHref: string;
}): Html {
  return html`
<h1>${v.heading}</h1>
<p>${v.maskedEmail} に6桁のコードを送りました。5分以内に入力してください。</p>
${alert(v.error)}${alert(v.notice, "info")}
<form method="post" action="${v.action}" class="stack">
<label for="otp">確認コード（6桁）</label>
<input id="otp" name="otp" type="text" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" required class="code">
<button type="submit" class="btn">確認する</button>
</form>
${postButton(v.resendAction, "コードを再送する", "btn btn-plain")}
${mailHelp()}
<p><a href="${v.backHref}">戻る</a></p>`;
}

// ---------- マイページ ----------

export type MethodRow = {
  name: string;
  status: string;
  action?: { href: string; label: string; danger?: boolean };
};
export type PasskeyRow = { id: string; name: string; createdAt: string; singleDevice: boolean };
export type SessionRow = { label: string; lastUsed: string; current: boolean };
export type NewDeviceRow = { label: string; when: string };

export type MypageView = {
  name: string;
  email: string | null;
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
${v.newDevices.length
  ? html`<section class="alert warn" role="status">
<h2>新しい端末からのログイン</h2>
<ul>${v.newDevices.map((d) => html`<li>${d.when}　${d.label}</li>`)}</ul>
<p>心当たりがなければ「ほかの端末をログアウト」を押し、LINE・Googleのパスワードも変更してください。</p>
${postButton("/sessions/revoke-others", "ほかの端末をログアウト", "btn btn-danger")}
</section>`
  : ""}

<section>
<h2>お客さま情報</h2>
<dl>
<dt>お名前</dt><dd>${v.name || "未設定"}</dd>
<dt>メールアドレス</dt><dd>${v.email ?? "未登録"}</dd>
<dt>登録日</dt><dd>${v.createdAt}</dd>
</dl>
</section>

<section>
<h2>ログイン方法</h2>
<ul class="rows">
${v.methods.map(
  (m) => html`<li><div><strong>${m.name}</strong><br><span class="sub">${m.status}</span></div>
${m.action ? html`<a class="btn btn-small${m.action.danger ? " btn-danger-outline" : ""}" href="${m.action.href}">${m.action.label}</a>` : ""}</li>`,
)}
${v.passkeys.map(
  (p) => html`<li><div><strong>顔・指紋（パスキー）</strong><br><span class="sub">${p.name}・${p.createdAt}登録${p.singleDevice ? "・この端末だけに保存" : ""}</span></div>
<a class="btn btn-small btn-danger-outline" href="/passkeys/${p.id}/delete">削除</a></li>`,
)}
</ul>
${v.canAddPasskey ? html`<a class="btn" href="/passkeys/add">顔・指紋でログインできるようにする</a>` : ""}
</section>

<section>
<h2>ログイン中の端末</h2>
<ul class="rows">
${v.sessions.map(
  (s) => html`<li><div><strong>${s.label}</strong>${s.current ? html`<span class="tag">この端末</span>` : ""}<br><span class="sub">最終利用 ${s.lastUsed}</span></div></li>`,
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
.btn-passkey{background:#0b57d0;color:#fff}
.btn-danger{background:#b3261e;color:#fff}
.btn-small{width:auto;min-height:48px;font-size:18px;padding:8px 16px;background:#fff;color:#1a1a1a;border-color:#1a1a1a;flex:none}
.btn-danger-outline{color:#b3261e;border-color:#b3261e}
label{font-weight:700}
input[type=email],input[type=text]{width:100%;min-height:60px;font-size:20px;padding:12px 16px;border:2px solid #747775;border-radius:12px;font-family:inherit}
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
[hidden]{display:none!important}
`;

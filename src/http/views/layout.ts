// 画面の HTML の共通部分。html`` は埋め込む値を自動でエスケープする。
import { html, raw } from "hono/html";
import type { HtmlEscapedString } from "hono/utils/html";

export type Html = HtmlEscapedString | Promise<HtmlEscapedString>;

export type Page = {
  title: string;
  app: string;
  body: Html;
  passkeyScript?: boolean | undefined;
  turnstile?: boolean | undefined;
  resendScript?: boolean | undefined;
  /** 入力欄の検査（/assets/form.js） */
  formScript?: boolean | undefined;
  /** アイコンの切り抜き（/assets/icon.js） */
  iconScript?: boolean | undefined;
};

export function pageHtml({
  cssVersion,
  title,
  app,
  body,
  passkeyScript,
  turnstile,
  resendScript,
  formScript,
  iconScript,
}: Page & { cssVersion: string }): Html {
  return html`<!doctype html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="strict-origin-when-cross-origin">
<title>${title}｜${app}</title>
<link rel="stylesheet" href="/assets/app.css?v=${cssVersion}">
${passkeyScript ? raw('<script src="/assets/passkey.js" defer></script>') : ""}
${resendScript ? raw('<script src="/assets/resend.js" defer></script>') : ""}
${formScript ? raw('<script src="/assets/field-rules.js" defer></script><script src="/assets/form.js" defer></script>') : ""}
${iconScript ? raw('<script src="/assets/icon-rules.js" defer></script><script src="/assets/icon.js" defer></script>') : ""}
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

export const alert = (text?: string | null, kind: "error" | "info" = "error") =>
  text ? html`<p class="alert ${kind}" role="${kind === "error" ? "alert" : "status"}">${text}</p>` : "";

export const postButton = (action: string, label: string, cls = "btn", hidden: Record<string, string> = {}) => html`
<form method="post" action="${action}">
${Object.entries(hidden).map(([k, v]) => html`<input type="hidden" name="${k}" value="${v}">`)}
<button type="submit" class="${cls}">${label}</button>
</form>`;

/**
 * コードの再送ボタン。wait 秒たつまでは押せないようにし、残り時間を出す（/assets/resend.js）。
 * JavaScript が動かないときは押せるままにし、早すぎればサーバーが「前のコードが使える」と案内する
 */
export const resendButton = (action: string, label: string, wait: number, hidden: Record<string, string> = {}) => html`
<form method="post" action="${action}">
${Object.entries(hidden).map(([k, v]) => html`<input type="hidden" name="${k}" value="${v}">`)}
<button type="submit" class="btn btn-plain"${wait > 0 ? html` data-wait="${wait}"` : ""}>${label}</button>
</form>`;

export const passkeyButton = (mode: "login" | "reauth", next: string, label: string) => html`
<div class="passkey" data-passkey="${mode}" data-next="${next}" hidden>
<button type="button" class="btn btn-passkey">${label}</button>
<p class="hint">パスキーを使います。スマホの顔認証・指紋認証・画面ロックで確認します。</p>
<p class="passkey-status alert error" role="alert" hidden></p>
</div>`;

/**
 * サービス管理者・事業者スタッフの画面のパスキーのボタン。会員とは別の API（api）を使い、失敗したときの案内（failed）も画面ごとに出す
 */
export const scopedPasskey = (v: {
  api: string;
  mode: "login" | "register";
  next: string;
  label: string;
  name?: string;
  failed: string;
}) => html`
<div class="passkey" data-passkey="${v.mode}" data-next="${v.next}" data-name="${v.name ?? ""}" data-api="${v.api}" data-failed="${v.failed}">
<button type="button" class="btn btn-passkey" hidden>${v.label}</button>
<p class="passkey-status alert error" role="alert" hidden></p>
<p class="passkey-unsupported alert error" hidden>この端末・ブラウザはパスキーに対応していません。SafariやChromeで開き直してください。</p>
</div>
<noscript><p class="alert error">この機能はJavaScriptが有効なブラウザでだけ使えます。</p></noscript>`;

export const mailHelp = () => html`
<details class="help">
<summary>メールが届かないとき</summary>
<p>迷惑メールフォルダを確認してください。携帯電話会社のメール（docomo・au・SoftBank など）を使っている場合は、受信設定でドメインの受信を許可してください。</p>
</details>`;

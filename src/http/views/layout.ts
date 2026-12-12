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

export const alert = (text?: string | null, kind: "error" | "info" = "error") =>
  text ? html`<p class="alert ${kind}" role="${kind === "error" ? "alert" : "status"}">${text}</p>` : "";

/** 入力の誤りをまとめて出す */
export const errorList = (errors: string[]) =>
  errors.length
    ? html`<div class="alert error" role="alert"><ul>${errors.map((e) => html`<li>${e}</li>`)}</ul></div>`
    : "";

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

export const mailHelp = () => html`
<details class="help">
<summary>メールが届かないとき</summary>
<p>迷惑メールフォルダを確認してください。携帯電話会社のメール（docomo・au・SoftBank など）を使っている場合は、受信設定でドメインの受信を許可してください。</p>
</details>`;

export type NameValues = { familyName?: string; givenName?: string };
export type KanaValues = { familyNameKana?: string; givenNameKana?: string };

export const nameFields = (v: NameValues) => html`
<div class="pair">
<div><label for="familyName">姓</label>
<input id="familyName" name="familyName" type="text" autocomplete="family-name" maxlength="30" required value="${v.familyName ?? ""}"></div>
<div><label for="givenName">名</label>
<input id="givenName" name="givenName" type="text" autocomplete="given-name" maxlength="30" required value="${v.givenName ?? ""}"></div>
</div>`;

/** お名前の読み（セイ・メイ）。ひらがなで入力してもカタカナに直す（src/domain/kana.ts） */
export const kanaFields = (v: KanaValues) => html`
<div class="pair">
<div><label for="familyNameKana">セイ</label>
<input id="familyNameKana" name="familyNameKana" type="text" maxlength="30" required value="${v.familyNameKana ?? ""}"></div>
<div><label for="givenNameKana">メイ</label>
<input id="givenNameKana" name="givenNameKana" type="text" maxlength="30" required value="${v.givenNameKana ?? ""}"></div>
</div>`;

import { publicFields } from "../../http/views/public-profile.ts";
import {
  errorSummary,
  nameFields,
  kanaFields,
  textField,
  type NameValues,
  type KanaValues,
} from "../../http/views/fields.ts";
import { type FieldError, FIELDS } from "../../http/fields.ts";
import { html } from "hono/html";
import { iconImage } from "../../http/views/icon.ts";
import { alert, type Html, postButton } from "../../http/views/layout.ts";

export type MethodRow = {
  name: string;
  status: string;
  action?: { href: string; label: string; danger?: boolean } | undefined;
};
type PasskeyRow = { id: string; name: string; createdAt: string; singleDevice: boolean };
type SessionRow = { label: string; lastUsed: string; current: boolean };
type NewDeviceRow = { label: string; when: string };
/** 最近の操作の 1 行。device は端末名（運営の操作は「運営」） */
type HistoryRow = { action: string; when: string; device: string };

export type MypageView = {
  /** アイコンの画像のキー。未設定なら null（人の形の既定のアイコンを出す） */
  iconKey: string | null;
  username: string;
  edit?: { username: string; errors: FieldError[] } | undefined;
  customer?:
    | { revision: string; values: NameValues & KanaValues & { phone: string }; errors: FieldError[] }
    | undefined;
  mailEnabled: boolean;
  name: string;
  /** お名前の読み（セイ メイ）。未登録なら null */
  kana: string | null;
  email: string | null;
  phone: string | null;
  createdAt: string;
  methods: MethodRow[];
  passkeys: PasskeyRow[];
  canAddPasskey: boolean;
  /** ログイン方法がメールアドレスだけなら、勧めるほかの方法（「顔・指紋、LINE、Google のどれか」など）。勧めないなら null */
  recommendOthers: string | null;
  sessions: SessionRow[];
  newDevices: NewDeviceRow[];
  /** 最近の操作（新しい順） */
  history: HistoryRow[];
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

${profileSection(v)}
${customerSection(v)}

<section>
<h2>ログイン方法</h2>
${
  v.recommendOthers
    ? html`<p class="callout">メールアドレスが使えなくなったときのために、${v.recommendOthers}も登録しておくと、そちらでログインしてメールアドレスを変えられます。</p>`
    : ""
}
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

<section id="history">
<h2>最近の操作</h2>
${
  v.history.length
    ? html`<ul class="rows">
${v.history.map((h) => html`<li><div><strong>${h.action}</strong><br><span class="sub">${h.when}・${h.device}</span></div></li>`)}
</ul>`
    : html`<p>まだ記録はありません。</p>`
}
</section>

<div class="stack">
${postButton("/logout", "ログアウト", "btn btn-plain")}
</div>
<p class="small"><a href="/account/delete">退会する</a></p>`;
}

function profileSection(v: MypageView): Html {
  return html`<section id="public-profile">
<h2>公開プロフィール</h2>
<details${v.edit ? html` open` : ""}>
<summary class="profile-row">${iconImage(v.iconKey, 64)}<strong>${v.username || "未設定"}</strong><span class="btn btn-small">編集</span></summary>
<form method="post" action="/mypage/public-profile" class="stack editor" enctype="multipart/form-data" novalidate data-icon-form data-current="${v.username}">
<p class="hint">ほかの会員に表示されます。ユーザーネームは空欄で保存すると削除できます。</p>
${errorSummary(v.edit?.errors ?? [])}
${publicFields({ username: v.edit?.username ?? v.username, iconKey: v.iconKey, errors: v.edit?.errors ?? [] })}
<div class="pair"><a class="btn btn-plain" href="/mypage?cancel=1#public-profile">キャンセル</a><button class="btn" type="submit">保存</button></div>
</form>
</details>
</section>
`;
}

function customerSection(v: MypageView): Html {
  const edit = v.customer;
  return html`<section id="customer">
<div class="customer-row"><h2>お客様情報</h2>
${edit ? "" : html`<a class="btn btn-small" href="/mypage?edit=customer#customer">編集</a>`}</div>
${
  edit
    ? html`<form method="post" action="/mypage/customer" class="stack editor" novalidate>
<input id="revision" type="hidden" name="revision" value="${edit.revision}">
${errorSummary(edit.errors)}
${nameFields(edit.values, edit.errors)}
${kanaFields(edit.values, edit.errors)}
${textField(FIELDS.phone, edit.values.phone, edit.errors)}
<div class="pair"><a class="btn btn-plain" href="/mypage#customer">キャンセル</a><button class="btn" type="submit">保存</button></div>
</form>`
    : html`<dl>
<dt>お名前</dt><dd>${v.name || "未設定"}</dd>
<dt>お名前（カナ）</dt><dd>${v.kana ?? "未登録"}</dd>
<dt>電話番号</dt><dd>${v.phone ?? "未登録"}</dd>
</dl>`
}
<dl><dt class="customer-row">メールアドレス
${v.mailEnabled ? html`<a class="btn btn-small" href="/email/change">${v.email ? "変更" : "登録する"}</a>` : ""}
</dt><dd>${v.email ?? "未登録"}</dd>
<dt>登録日</dt><dd>${v.createdAt}</dd></dl>
</section>`;
}

// 配信するファイル（CSS と、自前のブラウザ用 JavaScript）
import { Hono } from "hono";
import fieldRulesScript from "../client/field-rules.client.js";
import formScript from "../client/form.client.js";
import iconRulesScript from "../client/icon-rules.client.js";
import iconScript from "../client/icon.client.js";
import passkeyScript from "../client/passkey.client.js";
import resendScript from "../client/resend.client.js";
import { CSS } from "./views/css.ts";

export const assets = new Hono();

const JS = "text/javascript; charset=utf-8";
// 入力欄の検査（form.js）は field-rules.js の規則を、アイコンの切り抜き（icon.js）は icon-rules.js の規則を使う
for (const [path, type, source] of [
  ["/assets/app.css", "text/css; charset=utf-8", CSS],
  ["/assets/resend.js", JS, resendScript],
  ["/assets/form.js", JS, formScript],
  ["/assets/field-rules.js", JS, fieldRulesScript],
  ["/assets/icon.js", JS, iconScript],
  ["/assets/icon-rules.js", JS, iconRulesScript],
  ["/assets/passkey.js", JS, passkeyScript],
] as const) {
  assets.get(path, (c) => c.body(source, 200, { "content-type": type, "cache-control": "public, max-age=3600" }));
}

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

assets.get("/assets/app.css", (c) =>
  c.body(CSS, 200, { "content-type": "text/css; charset=utf-8", "cache-control": "public, max-age=3600" }),
);
assets.get("/assets/resend.js", (c) =>
  c.body(resendScript, 200, {
    "content-type": "text/javascript; charset=utf-8",
    "cache-control": "public, max-age=3600",
  }),
);
// 入力欄の検査（form.js は、先に読み込む field-rules.js の規則を使う）と、アイコンの切り抜き（icon.js は icon-rules.js の規則を使う）
for (const [path, source] of [
  ["/assets/form.js", formScript],
  ["/assets/field-rules.js", fieldRulesScript],
  ["/assets/icon.js", iconScript],
  ["/assets/icon-rules.js", iconRulesScript],
] as const) {
  assets.get(path, (c) =>
    c.body(source, 200, {
      "content-type": "text/javascript; charset=utf-8",
      "cache-control": "public, max-age=3600",
    }),
  );
}
assets.get("/assets/passkey.js", (c) =>
  c.body(passkeyScript, 200, {
    "content-type": "text/javascript; charset=utf-8",
    "cache-control": "public, max-age=3600",
  }),
);

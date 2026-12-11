// 配信するファイル（CSS と、自前のブラウザ用 JavaScript）
import { Hono } from "hono";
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
assets.get("/assets/passkey.js", (c) =>
  c.body(passkeyScript, 200, {
    "content-type": "text/javascript; charset=utf-8",
    "cache-control": "public, max-age=3600",
  }),
);

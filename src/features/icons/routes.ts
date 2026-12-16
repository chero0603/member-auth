// アイコンの画像の配信。推測できない URL を知っていれば、ログインしていない人にも見せる（docs/rules.md「ユーザーネームとアイコン」）
import { Hono } from "hono";
import type { AppEnv } from "../../http/context.ts";

export const icons = new Hono<AppEnv>();

// キーは base64url の 43 文字（src/infra/icons.ts）。ほかの形は R2 を見ずに 404
icons.get("/icons/:file{[A-Za-z0-9_-]{43}\\.webp}", async (c) => {
  const key = c.req.param("file").slice(0, -".webp".length);
  // キーごとに中身は変わらないので、キーを ETag にする。ブラウザーなどには置いてよいが、使うたびに確かめ直させ
  // （no-cache）、消した画像は前の URL でも見せない
  const headers = { "cache-control": "no-cache", etag: `"${key}"` };
  if (c.req.header("if-none-match") === headers.etag)
    return (await c.var.icons.exists(key)) ? c.body(null, 304, headers) : c.notFound();
  const body = await c.var.icons.get(key);
  if (!body) return c.notFound();
  return c.body(body, 200, { "content-type": "image/webp", ...headers });
});

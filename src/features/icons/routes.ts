// アイコンの画像の配信。推測できない URL を知っていれば、ログインしていない人にも見せる（docs/rules.md「ユーザーネームとアイコン」）
import { Hono } from "hono";
import type { AppEnv } from "../../http/context.ts";

export const icons = new Hono<AppEnv>();

// キーは base64url の 43 文字（src/infra/icons.ts）。ほかの形は R2 を見ずに 404
icons.get("/icons/:file{[A-Za-z0-9_-]{43}\\.webp}", async (c) => {
  const body = await c.var.icons.get(c.req.param("file").slice(0, -".webp".length));
  if (!body) return c.notFound();
  // 登録・削除のたびに URL が変わるので、ブラウザーなどに置いてよい（運営が消したときに残るのは最長 1 時間）
  return c.body(body, 200, { "content-type": "image/webp", "cache-control": "public, max-age=3600" });
});

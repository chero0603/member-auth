// パスキー（顔・指紋でのログイン）の追加・削除。登録の操作は src/client/passkey.client.js
import { Hono } from "hono";
import { deviceLabel } from "../../domain/ua.ts";
import type { AppEnv } from "../../http/context.ts";
import { render } from "../../http/render.ts";
import { requireFresh } from "../../http/session.ts";
import { confirmBody } from "../../http/views/pages.ts";
import { passkeyAddBody } from "./views.ts";

export const passkeys = new Hono<AppEnv>();

passkeys.get("/passkeys/add", async (c) => {
  const s = await requireFresh(c, "/passkeys/add", "顔・指紋でのログインの登録");
  if (s instanceof Response) return s;
  return render(c, "顔・指紋でログインできるようにする", passkeyAddBody(deviceLabel(c.req.header("user-agent"))), {
    passkey: true,
  });
});

passkeys.get("/passkeys/:id{[A-Za-z0-9_-]+}/delete", async (c) => {
  const id = c.req.param("id");
  const s = await requireFresh(c, `/passkeys/${id}/delete`, "パスキーの削除");
  if (s instanceof Response) return s;
  const pk = await c.var.store.passkeys.find(id, s.user.id);
  if (!pk) return c.redirect("/mypage");
  return render(
    c,
    "パスキーを削除する",
    confirmBody({
      heading: "パスキーを削除する",
      lines: [
        `「${pk.name || "パスキー"}」を削除します。端末側に残ったパスキーも、スマホやパソコンの設定から削除してください。`,
      ],
      action: `/passkeys/${id}/delete`,
      button: "削除する",
      danger: true,
    }),
  );
});

passkeys.post("/passkeys/:id{[A-Za-z0-9_-]+}/delete", async (c) => {
  const id = c.req.param("id");
  const s = await requireFresh(c, `/passkeys/${id}/delete`, "パスキーの削除");
  if (s instanceof Response) return s;
  await c.get("auth").api.deletePasskey({ body: { id }, headers: c.req.raw.headers });
  return c.redirect("/mypage?done=passkey-deleted");
});

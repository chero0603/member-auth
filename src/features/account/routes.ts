// 退会
import { Hono } from "hono";
import { deviceCookieName } from "../../domain/session.ts";
import { redirectWithCookies } from "../../http/auth-response.ts";
import { clearCookie } from "../../http/code-cookies.ts";
import type { AppEnv } from "../../http/context.ts";
import { render } from "../../http/render.ts";
import { requireFresh } from "../../http/session.ts";
import { confirmBody } from "../../http/views/pages.ts";

export const account = new Hono<AppEnv>();

account.get("/account/delete", async (c) => {
  const s = await requireFresh(c, "/account/delete", "退会");
  if (s instanceof Response) return s;
  return render(
    c,
    "退会する",
    confirmBody({
      heading: "退会する",
      lines: [
        "退会すると、会員情報・登録したログイン方法・ログイン中の端末の記録をすべて削除します。",
        "削除した情報は元に戻せません。もう一度使うときは、新しく会員登録が必要です。",
      ],
      action: "/account/delete",
      button: "退会する",
      danger: true,
    }),
  );
});

account.post("/account/delete", async (c) => {
  const s = await requireFresh(c, "/account/delete", "退会");
  if (s instanceof Response) return s;
  const res = await c.get("auth").api.deleteUser({ body: {}, headers: c.req.raw.headers, asResponse: true });
  if (!res.ok) {
    c.var.emit({ event: "account.delete_failed", upstream_status: res.status });
    return c.redirect("/mypage?error=delete_failed");
  }
  clearCookie(c, deviceCookieName(c.env.config));
  return redirectWithCookies(c, "/?done=deleted", res.headers);
});

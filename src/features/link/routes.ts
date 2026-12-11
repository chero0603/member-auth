// ログイン方法（LINE・Google）の追加・解除
import { Hono } from "hono";
import { canRemove, providerSchema } from "../../domain/member.ts";
import { redirectUrl, redirectWithCookies } from "../../http/auth-response.ts";
import type { AppEnv } from "../../http/context.ts";
import { loadAccounts } from "../../http/member.ts";
import { render } from "../../http/render.ts";
import { requireFresh } from "../../http/session.ts";
import { confirmBody } from "../../http/views/pages.ts";

export const link = new Hono<AppEnv>();

const PROVIDER_NAME = { line: "LINE", google: "Google" } as const;

link.get("/link/:provider{line|google}", async (c) => {
  const provider = providerSchema.parse(c.req.param("provider"));
  if (!c.env.config.providers[provider]) return c.redirect("/mypage");
  const s = await requireFresh(c, `/link/${provider}`, `${PROVIDER_NAME[provider]}の登録`);
  if (s instanceof Response) return s;
  return render(
    c,
    `${PROVIDER_NAME[provider]}を登録する`,
    confirmBody({
      heading: `${PROVIDER_NAME[provider]}を登録する`,
      lines: [
        `${PROVIDER_NAME[provider]}の画面に移動します。登録すると、次回から${PROVIDER_NAME[provider]}でもログインできます。`,
      ],
      action: `/link/${provider}`,
      button: `${PROVIDER_NAME[provider]}の画面へ進む`,
    }),
  );
});

link.post("/link/:provider{line|google}", async (c) => {
  const provider = providerSchema.parse(c.req.param("provider"));
  if (!c.env.config.providers[provider]) return c.redirect("/mypage");
  const s = await requireFresh(c, `/link/${provider}`, `${PROVIDER_NAME[provider]}の登録`);
  if (s instanceof Response) return s;
  const res = await c.get("auth").api.linkSocialAccount({
    body: { provider, callbackURL: "/mypage?done=linked", errorCallbackURL: "/mypage" },
    headers: c.req.raw.headers,
    asResponse: true,
  });
  const url = await redirectUrl(res);
  if (!url) return c.redirect("/mypage?error=unable_to_link_account");
  return redirectWithCookies(c, url, res.headers);
});

link.get("/unlink/:provider{line|google}", async (c) => {
  const provider = providerSchema.parse(c.req.param("provider"));
  const s = await requireFresh(c, `/unlink/${provider}`, `${PROVIDER_NAME[provider]}の解除`);
  if (s instanceof Response) return s;
  return render(
    c,
    `${PROVIDER_NAME[provider]}を解除する`,
    confirmBody({
      heading: `${PROVIDER_NAME[provider]}を解除する`,
      lines: [
        `解除すると、${PROVIDER_NAME[provider]}ではログインできなくなります。ほかの登録済みの方法でログインしてください。`,
      ],
      action: `/unlink/${provider}`,
      button: "解除する",
      danger: true,
    }),
  );
});

link.post("/unlink/:provider{line|google}", async (c) => {
  const provider = providerSchema.parse(c.req.param("provider"));
  const s = await requireFresh(c, `/unlink/${provider}`, `${PROVIDER_NAME[provider]}の解除`);
  if (s instanceof Response) return s;
  const accounts = await loadAccounts(c);
  const target = accounts.find((a) => a.providerId === provider);
  if (!target || !canRemove(c.env.config, s.user, accounts, provider)) return c.redirect("/mypage");
  await c.get("auth").api.unlinkAccount({ body: { accountId: target.id }, headers: c.req.raw.headers });
  return c.redirect("/mypage?done=unlinked");
});

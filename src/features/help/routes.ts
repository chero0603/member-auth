// 案内のページ（ログインしていなくても開ける）
import { Hono } from "hono";
import type { AppEnv } from "../../http/context.ts";
import { render } from "../../http/render.ts";
import { recoveryBody } from "./views.ts";

export const help = new Hono<AppEnv>();

help.get("/help/recovery", (c) => {
  const { providers, supportUrl } = c.env.config;
  return render(c, "メールアドレスが使えなくなった方", recoveryBody({ ...providers, supportUrl }));
});

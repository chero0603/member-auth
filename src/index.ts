// Workers の入口。環境変数はここで 1 回だけ検査し、アプリには検査済みの設定と秘密だけを渡す（src/config.ts）
import { app } from "./app.ts";
import { loadBindings } from "./config.ts";
import type { Env } from "./env.ts";
import { CSP_BASE, SECURITY_HEADERS } from "./http/headers.ts";
import { cleanup } from "./infra/db/cleanup.ts";

export default {
  fetch: (req, env, ctx) => {
    const loaded = loadBindings(req, env);
    if (loaded.ok) return app.fetch(req, loaded.bindings, ctx);
    console.error(loaded.error);
    // 設定を読めないので HSTS は付けない（BASE_URL が https かどうか分からないため）
    return new Response("エラーが発生しました。時間をおいて、もう一度お試しください。", {
      status: 500,
      headers: {
        ...SECURITY_HEADERS,
        "Content-Security-Policy": CSP_BASE,
        "Cache-Control": "no-store",
        "content-type": "text/plain; charset=utf-8",
      },
    });
  },
  scheduled: (_controller, env, ctx) => ctx.waitUntil(cleanup(env.DB)),
} satisfies ExportedHandler<Env>;

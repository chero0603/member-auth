// Workers の入口。環境変数はここで 1 回だけ検査し、アプリの合成（src/app.ts の handle）には検査済みの設定と秘密だけを渡す（src/config.ts）
import { createLogger } from "./infra/log.ts";
import { handle } from "./app.ts";
import { loadBindings } from "./config.ts";
import type { Env } from "./env.ts";
import { CSP_BASE, SECURITY_HEADERS } from "./http/headers.ts";
import { cleanupDrafts } from "./infra/icons.ts";
import { cleanup } from "./infra/db/cleanup.ts";
import { sendMail } from "./infra/mail.ts";
import { dispatch } from "./infra/notification-outbox.ts";
import { connect } from "cloudflare:sockets";

export default {
  fetch: (req, env, ctx) => {
    const log = createLogger("http");
    const loaded = loadBindings(req, env);
    if (loaded.ok) return handle(req, loaded.bindings, ctx, log);
    log.emit({ event: "config.invalid" });
    log.finish();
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
  scheduled: (controller, env, ctx) => {
    const log = createLogger("cron");
    if (controller.cron === "23 18 * * *")
      ctx.waitUntil(
        Promise.all([cleanup(env.DB), cleanupDrafts(env.ICONS, new Date())])
          .catch(() => {
            log.emit({ event: "cleanup.failed" });
            throw new Error("cleanup.failed");
          })
          .finally(() => log.finish()),
      );
    if (controller.cron === "*/5 * * * *") {
      const loaded = loadBindings(new Request("https://scheduled.member-auth.invalid"), env);
      if (!loaded.ok) {
        log.emit({ event: "config.invalid" });
        log.finish();
        return;
      }
      const { config, secrets } = loaded.bindings;
      ctx.waitUntil(dispatch(env.DB, (mail) => sendMail(config, secrets, mail, connect), log));
    }
  },
} satisfies ExportedHandler<Env>;

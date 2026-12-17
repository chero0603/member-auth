// Workers の入口。環境変数はここで 1 回だけ検査し、アプリの合成（src/app.ts の handle）には検査済みの設定と秘密だけを渡す（src/config.ts）
import { handle } from "./app.ts";
import { loadBindings } from "./config.ts";
import type { Env } from "./env.ts";
import { CSP_BASE, SECURITY_HEADERS } from "./http/headers.ts";
import { cleanupDrafts } from "./infra/icons.ts";
import { cleanup } from "./infra/db/cleanup.ts";
import { sendMail } from "./infra/mail.ts";
import { sendPendingMails } from "./infra/notification-outbox.ts";
import { connect } from "cloudflare:sockets";

export default {
  fetch: (req, env, ctx) => {
    const loaded = loadBindings(req, env);
    if (loaded.ok) return handle(req, loaded.bindings, ctx);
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
  scheduled: (controller, env, ctx) => {
    if (controller.cron === "23 18 * * *")
      ctx.waitUntil(Promise.all([cleanup(env.DB), cleanupDrafts(env.ICONS, new Date())]));
    if (controller.cron === "*/5 * * * *") {
      const loaded = loadBindings(new Request("https://scheduled.member-auth.invalid"), env);
      if (!loaded.ok) {
        console.error(loaded.error);
        return;
      }
      const { config, secrets } = loaded.bindings;
      ctx.waitUntil(
        sendPendingMails(env.DB, (mail) => sendMail(config, secrets, mail, connect)).catch((error) => {
          const reason = error instanceof Error ? error.name : "UnknownError";
          console.error("送信待ち通知の処理に失敗しました", reason);
        }),
      );
    }
  },
} satisfies ExportedHandler<Env>;

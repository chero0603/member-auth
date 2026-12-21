import type { C } from "./context.ts";
import { CSP_PASSKEY, CSP_PASSKEY_TURNSTILE, CSP_SCRIPT, CSP_TURNSTILE } from "./headers.ts";
import { pageHtml, type Page } from "./views/layout.ts";
import { CSS } from "./views/css.ts";
import { sha256 } from "../domain/hash.ts";

/** 以前の CSS がキャッシュに残っていても、HTML と同じ版を読み込む。 */
export const layout = async (page: Page) => pageHtml({ ...page, cssVersion: await sha256(CSS) });

/** 画面を返す。使うスクリプトに合わせて CSP を選ぶ */
export function render(
  c: C,
  title: string,
  body: Page["body"],
  opts: {
    passkey?: boolean;
    turnstile?: boolean;
    resend?: boolean;
    /** 入力欄の検査（/assets/form.js） */
    form?: boolean;
    /** アイコンの切り抜き（/assets/icon.js） */
    icon?: boolean;
    status?: 200 | 400 | 403 | 404 | 429 | 503 | undefined;
  } = {},
) {
  if (opts.resend || opts.form || opts.icon) c.set("csp", CSP_SCRIPT);
  if (opts.passkey) c.set("csp", CSP_PASSKEY);
  if (opts.turnstile) c.set("csp", opts.passkey ? CSP_PASSKEY_TURNSTILE : CSP_TURNSTILE);
  return c.html(
    layout({
      title,
      app: c.env.config.appName,
      body,
      passkeyScript: opts.passkey,
      turnstile: opts.turnstile,
      resendScript: opts.resend,
      formScript: opts.form,
      iconScript: opts.icon,
    }),
    opts.status ?? 200,
  );
}

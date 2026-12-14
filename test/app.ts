// 単体テストから、実物のアプリ（src/app.ts の handle）を動かす。差し替えるのは外部だけ: D1 はメモリ上の SQLite（本番と同じ
// migrations/ を当てる）、メールは送信方法 console（ターミナルに出す行を受け取る）。Workers だけにあるもの（cloudflare:sockets と、
// *.client.js を文字列として取り込む wrangler の rules）は、Node の読み込みのフックで補う
import { randomBytes } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import type { TestContext } from "node:test";
import { z } from "zod";
import type { Bindings } from "../src/config.ts";
import { appConfig } from "./helpers.ts";

registerHooks({
  resolve: (specifier, context, next) =>
    specifier === "cloudflare:sockets"
      ? {
          url: "data:text/javascript,export const connect = () => { throw new Error('ソケットは開かない'); };",
          shortCircuit: true,
        }
      : next(specifier, context),
  load: (url, context, next) =>
    url.endsWith(".client.js")
      ? {
          format: "module",
          source: `export default ${JSON.stringify(readFileSync(new URL(url), "utf8"))};`,
          shortCircuit: true,
        }
      : next(url, context),
});
const { handle } = await import("../src/app.ts");

const ORIGIN = "http://localhost:8787";
const migrations = new URL("../migrations/", import.meta.url);

/** D1 に問い合わせる直前に呼ぶ。待つと、その問い合わせの前に、ほかの処理を割り込ませられる（D1 も問い合わせのあいだに割り込める） */
export type Before = (sql: string) => Promise<void> | void;

/** メモリ上の SQLite を、アプリと Better Auth が使う範囲の D1 の形にする */
function d1(db: DatabaseSync, before: Before) {
  const run = (sql: string, values: SQLInputValue[]) => {
    const total = () => Number(db.prepare("SELECT total_changes() AS n").get()?.["n"]);
    const start = total();
    const results = db.prepare(sql).all(...values);
    return { success: true, results, meta: { changes: total() - start } };
  };
  const prepare = (sql: string, values: SQLInputValue[] = []) => ({
    // D1 は真偽値も受け取る
    bind: (...next: (SQLInputValue | boolean)[]) =>
      prepare(
        sql,
        next.map((v) => (typeof v === "boolean" ? Number(v) : v)),
      ),
    now: () => run(sql, values),
    all: async () => {
      await before(sql);
      return run(sql, values);
    },
    run: async () => {
      await before(sql);
      return run(sql, values);
    },
    first: async () => {
      await before(sql);
      return run(sql, values).results[0] ?? null;
    },
  });
  return {
    prepare: (sql: string) => prepare(sql),
    // Better Auth は、exec があることで D1 と見分ける
    exec: (sql: string) => db.exec(sql),
    /** まとめて流す。1 つのトランザクションなので、途中には割り込めない */
    batch: async (statements: ReturnType<typeof prepare>[]) => {
      await before("BEGIN");
      db.exec("BEGIN");
      try {
        const results = statements.map((s) => s.now());
        db.exec("COMMIT");
        return results;
      } catch (e) {
        db.exec("ROLLBACK");
        throw e;
      }
    },
  };
}

export type App = ReturnType<typeof startApp>;

/** アプリを動かす。会員・セッションなどは db で直接見る */
export function startApp(t: TestContext) {
  const db = new DatabaseSync(":memory:");
  for (const file of readdirSync(migrations).sort()) db.exec(readFileSync(new URL(file, migrations), "utf8"));
  const hook: { before: Before } = { before: () => {} };
  const printed: string[] = [];
  t.mock.method(console, "log", (line: unknown) => printed.push(String(line)));
  const bindings: Bindings = {
    DB: z.custom<D1Database>().parse(d1(db, (sql) => hook.before(sql))),
    config: appConfig({ baseUrl: ORIGIN, secure: false, mail: { transport: "console" } }),
    secrets: {
      authSecret: randomBytes(32).toString("base64"),
      line: { clientId: "line-id", clientSecret: "line-secret" },
      google: { clientId: "google-id", clientSecret: "google-secret" },
      ses: undefined,
      smtp: undefined,
      turnstileSecretKey: undefined,
    },
  };
  const background: Promise<unknown>[] = [];
  const context = z.custom<ExecutionContext>().parse({
    waitUntil: (p: Promise<unknown>) => background.push(p),
    passThroughOnException: () => {},
  });
  return {
    db,
    hook,
    /** 送ったメール（新しいものが後ろ） */
    mails: () =>
      printed.flatMap((text) => {
        const m = /^\[mail\] to=(.*)\n\[mail\] subject=(.*)\n([\s\S]*)$/.exec(text);
        return m ? [{ to: m[1] ?? "", subject: m[2] ?? "", text: m[3] ?? "" }] : [];
      }),
    /** 応答の後に続く処理（通知メールの送信など）が終わるまで待つ */
    settle: async () => {
      await Promise.all(background.splice(0));
    },
    browser: () => browser((req) => handle(req, bindings, context)),
  };
}

/** Cookie を持つブラウザ（タブは同じ Cookie を使う） */
function browser(send: (req: Request) => Response | Promise<Response>) {
  const cookies = new Map<string, string>();
  const request = async (method: "GET" | "POST", path: string, form?: Record<string, string>) => {
    const res = await send(
      new Request(ORIGIN + path, {
        method,
        headers: {
          cookie: [...cookies].map(([k, v]) => `${k}=${v}`).join("; "),
          origin: ORIGIN,
          "cf-connecting-ip": "192.0.2.1",
        },
        ...(form ? { body: new URLSearchParams(form) } : {}),
      }),
    );
    for (const line of res.headers.getSetCookie()) {
      const [pair = "", ...attrs] = line.split(";");
      const at = pair.indexOf("=");
      if (attrs.some((a) => /^\s*max-age=0$/i.test(a))) cookies.delete(pair.slice(0, at));
      else cookies.set(pair.slice(0, at), pair.slice(at + 1));
    }
    const location = res.headers.get("location")?.replace(ORIGIN, "") ?? null;
    return { status: res.status, location, headers: res.headers, text: await res.text() };
  };
  return {
    cookies,
    get: (path: string) => request("GET", path),
    post: (path: string, form: Record<string, string> = {}) => request("POST", path, form),
  };
}

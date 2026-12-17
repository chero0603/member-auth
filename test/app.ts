// 単体テストから、実物のアプリ（src/app.ts の handle）を動かす。差し替えるのは外部だけ: D1 はメモリ上の SQLite
// （test/d1.ts）、メールは送信方法 console（ターミナルに出す行を受け取る）。Workers だけにあるもの（cloudflare:sockets と、
// *.client.js を文字列として取り込む wrangler の rules）は、Node の読み込みのフックで補う
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import type { TestContext } from "node:test";
import { z } from "zod";
import type { AppConfig, Bindings, Secrets } from "../src/config.ts";
import { memoryD1 } from "./d1.ts";
import { type FakeImages, fakeImages, memoryR2 } from "./icons.ts";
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

export type App = ReturnType<typeof startApp>;

/**
 * アプリを動かす。会員・セッションなどは db で、置いたアイコンは icons で直接見る。設定と秘密、画像の変換の振る舞いは、
 * 変えたい項目だけ渡す
 */
export function startApp(
  t: TestContext,
  over: { config?: Partial<AppConfig>; secrets?: Partial<Secrets>; images?: Partial<FakeImages> } = {},
) {
  const { db, hook, binding } = memoryD1();
  const r2 = memoryR2();
  const images = fakeImages(over.images);
  const printed: string[] = [];
  t.mock.method(console, "log", (line: unknown) => printed.push(String(line)));
  const points: AnalyticsEngineDataPoint[] = [];
  const metricFaults = { write: false };
  const bindings: Bindings = {
    DB: binding,
    ICONS: r2.binding,
    IMAGES: images.binding,
    METRICS: z.custom<AnalyticsEngineDataset>().parse({
      writeDataPoint: (point: AnalyticsEngineDataPoint) => {
        if (metricFaults.write) throw new Error("計測の障害");
        points.push(point);
      },
    }),
    config: appConfig({ baseUrl: ORIGIN, secure: false, mail: { transport: "console" }, ...over.config }),
    secrets: {
      authSecret: randomBytes(32).toString("base64"),
      line: { clientId: "line-id", clientSecret: "line-secret" },
      google: { clientId: "google-id", clientSecret: "google-secret" },
      ses: undefined,
      smtp: undefined,
      turnstileSecretKey: undefined,
      ...over.secrets,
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
    /** R2 に置いたもの（キー → 中身） */
    icons: r2.objects,
    /** R2 の障害（delete を true にすると、画像の削除が失敗する） */
    iconFaults: r2.faults,
    /** 画像の変換を頼んだ内容 */
    conversions: images.calls,
    /** Analytics Engine に書いた点（古いものが前） */
    points,
    /** Analytics Engine の障害（write を true にすると、書き込みが例外になる） */
    metricFaults,
    bindings,
    context,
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
    /** ブラウザ。origin は開いたアドレス（既定は BASE_URL） */
    browser: (origin = new URL(bindings.config.baseUrl).origin) =>
      browser(origin, (req) => handle(req, bindings, context)),
  };
}

/** Cookie を持つブラウザ（タブは同じ Cookie を使う）。headers に足したヘッダーと、Cloudflare の位置情報 cf を、要求のたびに付ける */
function browser(origin: string, send: (req: Request) => Response | Promise<Response>) {
  const cookies = new Map<string, string>();
  const headers = new Map<string, string>();
  const from: { cf: unknown } = { cf: undefined };
  const request = async (method: "GET" | "POST", path: string, body?: URLSearchParams | string | FormData) => {
    const req = new Request(origin + path, {
      method,
      headers: {
        cookie: [...cookies].map(([k, v]) => `${k}=${v}`).join("; "),
        origin,
        "cf-connecting-ip": "192.0.2.1",
        ...(typeof body === "string" ? { "content-type": "application/json" } : {}),
        ...Object.fromEntries(headers),
      },
      ...(body === undefined ? {} : { body }),
    });
    Object.defineProperty(req, "cf", { value: from.cf });
    const res = await send(req);
    for (const line of res.headers.getSetCookie()) {
      const [pair = "", ...attrs] = line.split(";");
      const at = pair.indexOf("=");
      if (attrs.some((a) => /^\s*max-age=0$/i.test(a))) cookies.delete(pair.slice(0, at));
      else cookies.set(pair.slice(0, at), pair.slice(at + 1));
    }
    // ブラウザが移るのは転送（3xx）のときだけ。ほかの応答に Location が付いていても、画面はそのまま出る
    const moved = res.status >= 300 && res.status < 400;
    const location = moved ? (res.headers.get("location")?.replace(origin, "") ?? null) : null;
    return { status: res.status, location, headers: res.headers, text: await res.text() };
  };
  return {
    cookies,
    headers,
    from,
    get: (path: string) => request("GET", path),
    post: (path: string, form: Record<string, string> = {}) => request("POST", path, new URLSearchParams(form)),
    /** 画面の JavaScript や外からの、JSON での呼び出し */
    json: (path: string, body: object) => request("POST", path, JSON.stringify(body)),
    /** ファイルを添えたフォームの送信（multipart/form-data） */
    upload: (path: string, fields: Record<string, string | Blob>) => {
      const form = new FormData();
      for (const [name, value] of Object.entries(fields)) form.append(name, value);
      return request("POST", path, form);
    },
  };
}

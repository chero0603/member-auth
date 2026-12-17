// 環境変数（wrangler の vars と secrets）を、Workers の入口で 1 回だけ検査して型の付いた設定にする。
// 秘密を含まない設定（AppConfig）と秘密（Secrets）に分ける。秘密と D1 をそのまま扱うのは、入口（src/index.ts。定期処理の D1）、
// 合成（src/app.ts）、src/infra/ だけ。src/app.ts は、秘密と D1 を閉じ込めた関数（認証、D1 の読み書き、署名付き Cookie
// （src/http/cookies.ts）、送信、Turnstile）を c.var に入れる。画面の処理（src/features/・src/http/）の型には AppConfig しかなく
// （src/http/context.ts）、.secrets・.DB の読み出しは lint で止める。秘密の値と D1 そのものは、実行時にも Hono に渡さない。
// 必須（APP_NAME・BASE_URL・BETTER_AUTH_SECRET）が満たされないときだけ誤りにする。BETTER_AUTH_SECRET が空だと、
// Better Auth は公開されている既定の鍵で動いてしまうため。
// 任意の項目の解釈は従来どおり: 空文字や文字列以外は「設定なし」。送信方法・ログイン方法・Turnstile は、必要な値がそろったときだけ使う。
import { z } from "zod";
import { baseUrlForRequest, isLocalBaseUrl } from "./dev-origin.ts";
import { isSmtpAddress } from "./domain/email.ts";
import type { Env } from "./env.ts";

type MailSettings =
  | { transport: "off" }
  // 認証コードをログに出すだけ。BASE_URL が localhost のときだけ（LAN の端末から開いたときも含む。src/dev-origin.ts）。
  // BASE_URL そのものが LAN のアドレスや *.local のときは使わない
  | { transport: "console" }
  // 手元の受信箱（compose.yaml の Mailpit）
  | { transport: "mailpit"; url: string; from: string }
  // Amazon SES（API v2）。鍵は Secrets.ses
  | { transport: "ses"; region: string; from: string }
  // SMTP（レンタルサーバーのメールアカウントなど。src/infra/smtp.ts）。ユーザーとパスワードは Secrets.smtp
  | SmtpSettings;

/**
 * SMTP の送り先。security は、tls = 465 番で最初から TLS、starttls = 587 番で STARTTLS に切り替える、
 * none = 暗号化しない（送り先がこの PC（localhost・127.0.0.1）のときだけ。e2e の仮のサーバーなど）
 */
export type SmtpSettings = {
  transport: "smtp";
  host: string;
  port: number;
  security: "tls" | "starttls" | "none";
  from: string;
};

export type AppConfig = {
  appName: string;
  baseUrl: string;
  /** HTTPS で公開しているか（Cookie の Secure・HSTS） */
  secure: boolean;
  /** ログイン画面に出す利用規約・プライバシーポリシーの URL（https:// か http:// のときだけ） */
  termsUrl: string | undefined;
  privacyUrl: string | undefined;
  /** お問い合わせ先（https: のページか mailto:）。無ければ、お問い合わせの案内を出さない */
  supportUrl: string | undefined;
  mail: MailSettings;
  /** Turnstile のサイトキー（秘密鍵もあるときだけ。無ければ Turnstile を使わない） */
  turnstileSiteKey: string | undefined;
  /** 設定済みのログイン方法 */
  providers: { line: boolean; google: boolean };
};

type OAuthClient = { clientId: string; clientSecret: string };

export type Secrets = {
  /** Better Auth と、暗号化した Cookie の鍵 */
  authSecret: string;
  line: OAuthClient | undefined;
  google: OAuthClient | undefined;
  /** メールの送信方法が ses のときの鍵 */
  ses: { accessKeyId: string; secretAccessKey: string } | undefined;
  /** メールの送信方法が smtp のときのユーザーとパスワード */
  smtp: { user: string; password: string } | undefined;
  turnstileSecretKey: string | undefined;
};

/** 入口から合成（src/app.ts の handle）に渡す値（検査済みの設定と秘密、D1、アイコンの置き場所と変換）。Hono には渡さない */
export type Bindings = {
  DB: D1Database;
  /** アイコンの画像の置き場所（R2） */
  ICONS: R2Bucket;
  /** 画像の変換（Cloudflare Images） */
  IMAGES: ImagesBinding;
  /** 確認コードの送信と照合の匿名集計（Workers Analytics Engine）。無ければ数えない */
  METRICS: AnalyticsEngineDataset | undefined;
  config: AppConfig;
  secrets: Secrets;
};

/** 任意の項目。空文字や文字列以外（数値・null など）は設定なしとして扱う */
const text = z
  .unknown()
  .optional()
  .transform((v) => (typeof v === "string" && v !== "" ? v : undefined));

/** 決まった値のどれか。空や未知の値は "off"（その機能を使わない） */
const choice = <T extends string>(...values: T[]) =>
  z
    .unknown()
    .optional()
    .transform((v): T | "off" => values.find((c) => c === v) ?? "off");

const envSchema = z.object({
  APP_NAME: z.string().min(1),
  // 公開する URL は Origin（スキーム・ホスト・ポート）だけにする。パスなどが付いていると、Better Auth の baseURL と、
  // 画面が比べる Origin や戻り先の URL が食い違うので、設定の誤りにする。スキーム・ホストの大文字と末尾の / は直す
  BASE_URL: z
    .url({ protocol: /^https?$/, abort: true })
    .refine((v) => {
      const u = new URL(v);
      return u.pathname === "/" && !u.search && !u.hash;
    })
    .transform((v) => new URL(v).origin),
  BETTER_AUTH_SECRET: z.string().min(1),
  LINE_CHANNEL_ID: text,
  LINE_CHANNEL_SECRET: text,
  GOOGLE_CLIENT_ID: text,
  GOOGLE_CLIENT_SECRET: text,
  MAIL_TRANSPORT: choice("ses", "smtp", "mailpit", "console"),
  MAIL_FROM: text,
  MAILPIT_URL: text,
  SES_REGION: text,
  SES_ACCESS_KEY_ID: text,
  SES_SECRET_ACCESS_KEY: text,
  SMTP_HOST: text,
  SMTP_PORT: text,
  SMTP_USER: text,
  SMTP_PASSWORD: text,
  TURNSTILE_SITE_KEY: text,
  TURNSTILE_SECRET_KEY: text,
  TERMS_URL: text,
  PRIVACY_URL: text,
  SUPPORT_URL: text,
});
type ParsedEnv = z.infer<typeof envSchema>;

const OFF = { transport: "off" } as const;

const oauthClient = (clientId: string | undefined, clientSecret: string | undefined) =>
  clientId && clientSecret ? { clientId, clientSecret } : undefined;

const webUrl = (s: string | undefined) => (s && /^https?:\/\//.test(s) ? s : undefined);

/** お問い合わせ先。https: のページか mailto: のアドレスだけを受け付け、それ以外（javascript: など）はリンクにしない */
const supportUrl = (s: string | undefined) =>
  s && (/^https:\/\/[^\s/]+\S*$/.test(s) || /^mailto:[^\s@]+@[^\s@]+$/.test(s)) ? s : undefined;

const mailpitUrl = (e: ParsedEnv) => (e.MAILPIT_URL ?? "http://localhost:8025").replace(/\/+$/, "");

function mailSettings(e: ParsedEnv): MailSettings {
  switch (e.MAIL_TRANSPORT) {
    case "console":
      return isLocalBaseUrl(e.BASE_URL) ? { transport: "console" } : OFF;
    // Mailpit は手元の PC でしか届かないので、本番で選んでも外へは送られない
    case "mailpit":
      return { transport: "mailpit", url: mailpitUrl(e), from: e.MAIL_FROM ?? "no-reply@localhost" };
    case "ses":
      return e.MAIL_FROM && e.SES_REGION && e.SES_ACCESS_KEY_ID && e.SES_SECRET_ACCESS_KEY
        ? { transport: "ses", region: e.SES_REGION, from: e.MAIL_FROM }
        : OFF;
    case "smtp":
      return smtpSettings(e);
    case "off":
      return OFF;
  }
}

/** ホスト名（英数字とハイフンのラベルを . でつなぐ。ラベルの先頭と末尾にハイフンを置かない） */
const HOSTNAME = /^(?!-)[A-Za-z0-9-]{1,63}(?<!-)(?:\.(?!-)[A-Za-z0-9-]{1,63}(?<!-))*$/;

/**
 * SMTP は、送信元・ホスト・ポート・ユーザー・パスワードがそろい、暗号化して送れるときだけ使う（ユーザーとパスワードを
 * 送るため）。ポートで決め、465 は TLS、587 は STARTTLS。25 番は Cloudflare が止めているので使えない。
 * 暗号化しないのは、送り先がこの PC のときだけ
 */
function smtpSettings(e: ParsedEnv): MailSettings {
  const { MAIL_FROM: from, SMTP_HOST: host, SMTP_PORT: portText } = e;
  if (!from || !host || !e.SMTP_USER || !e.SMTP_PASSWORD) return OFF;
  // 形が違うと、送信が使えるように見えたまま、送るたびに失敗するので止める（表示名つきの MAIL_FROM、URL の形の SMTP_HOST など）
  if (!isSmtpAddress(from) || !HOSTNAME.test(host)) return OFF;
  const port = /^[0-9]{1,5}$/.test(portText ?? "") ? Number(portText) : 0;
  if (port < 1 || port > 65535) return OFF;
  if (host === "localhost" || host === "127.0.0.1") return { transport: "smtp", host, port, security: "none", from };
  if (port === 465) return { transport: "smtp", host, port, security: "tls", from };
  if (port === 587) return { transport: "smtp", host, port, security: "starttls", from };
  return OFF;
}

/** 設定が足りない・誤っているときは error を返す。値は秘密を含みうるので、error には項目名だけを入れる */
export function loadBindings(req: Request, env: Env): { ok: true; bindings: Bindings } | { ok: false; error: string } {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    const keys = [...new Set(parsed.error.issues.map((i) => i.path.join(".")))].join(", ");
    return { ok: false, error: `環境変数の設定に誤りがあります: ${keys}` };
  }
  const e = parsed.data;
  // ローカル開発で LAN のアドレスから開いたときは、そのアドレスを使う（src/dev-origin.ts）
  const baseUrl = baseUrlForRequest(req, e.BASE_URL);
  const line = oauthClient(e.LINE_CHANNEL_ID, e.LINE_CHANNEL_SECRET);
  const google = oauthClient(e.GOOGLE_CLIENT_ID, e.GOOGLE_CLIENT_SECRET);
  const turnstile = e.TURNSTILE_SITE_KEY && e.TURNSTILE_SECRET_KEY ? e.TURNSTILE_SECRET_KEY : undefined;
  const ses =
    e.SES_ACCESS_KEY_ID && e.SES_SECRET_ACCESS_KEY
      ? { accessKeyId: e.SES_ACCESS_KEY_ID, secretAccessKey: e.SES_SECRET_ACCESS_KEY }
      : undefined;
  const smtp = e.SMTP_USER && e.SMTP_PASSWORD ? { user: e.SMTP_USER, password: e.SMTP_PASSWORD } : undefined;

  const bindings: Bindings = {
    DB: env.DB,
    ICONS: env.ICONS,
    IMAGES: env.IMAGES,
    METRICS: env.METRICS,
    config: {
      appName: e.APP_NAME,
      baseUrl,
      secure: baseUrl.startsWith("https://"),
      termsUrl: webUrl(e.TERMS_URL),
      privacyUrl: webUrl(e.PRIVACY_URL),
      supportUrl: supportUrl(e.SUPPORT_URL),
      mail: mailSettings(e),
      turnstileSiteKey: turnstile ? e.TURNSTILE_SITE_KEY : undefined,
      providers: { line: Boolean(line), google: Boolean(google) },
    },
    secrets: { authSecret: e.BETTER_AUTH_SECRET, line, google, ses, smtp, turnstileSecretKey: turnstile },
  };
  return { ok: true, bindings };
}

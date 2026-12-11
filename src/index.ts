import { Hono, type Context, type MiddlewareHandler } from "hono";
import { z } from "zod";
import { csrf } from "hono/csrf";
import { HTTPException } from "hono/http-exception";
import { deleteCookie, getSignedCookie, setSignedCookie } from "hono/cookie";
import type { Env } from "./env.ts";
import { loadBindings, type AppConfig, type Bindings } from "./config.ts";
import { createAuth, deviceCookieName, isFresh, FRESH_AGE_SEC, type Auth } from "./auth.ts";
import { isPlaceholderEmail, mailEnabled, phoneChangedMail, phoneReleasedMail, sendMail, type Mail } from "./mail.ts";
import { formatPhone, maskPhone, normalizePhone } from "./phone.ts";
import { smsEnabled } from "./sms.ts";
import { check, record, sha256, waitSec, type Limit } from "./throttle.ts";
import { deviceLabel, formatJst, regionLabel } from "./ua.ts";
import * as v from "./views.ts";
import passkeyScript from "./client/passkey.client.js";
import resendScript from "./client/resend.client.js";

type Vars = { auth: Auth; csp: string; session: Session | null | undefined };
type AppEnv = { Bindings: Bindings; Variables: Vars };
type C = Context<AppEnv>;
type Session = NonNullable<Awaited<ReturnType<Auth["api"]["getSession"]>>>;

const app = new Hono<AppEnv>();

// ---------- 共通 ----------

const FORM_ACTION = "'self' https://access.line.me https://accounts.google.com";
const CSP_BASE = `default-src 'none'; style-src 'self'; img-src 'self' data:; form-action ${FORM_ACTION}; frame-ancestors 'none'; base-uri 'none'`;
const CSP_PASSKEY = `${CSP_BASE}; script-src 'self'; connect-src 'self'`;
const CSP_SCRIPT = `${CSP_BASE}; script-src 'self'`;
const CSP_TURNSTILE = `${CSP_BASE}; script-src https://challenges.cloudflare.com; frame-src https://challenges.cloudflare.com; connect-src https://challenges.cloudflare.com`;

/** すべての応答に付けるヘッダー（CSP・HSTS・Cache-Control は応答ごとに決める） */
const SECURITY_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Cross-Origin-Opener-Policy": "same-origin",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=()",
};

app.use("*", async (c, next) => {
  c.set("auth", createAuth(c.env, c.executionCtx));
  c.set("csp", CSP_BASE);
  await next();
  // c.header は、ヘッダーを変更できない Response でも作り直して設定する
  c.header("Content-Security-Policy", c.get("csp"));
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) c.header(name, value);
  if (c.env.config.secure) c.header("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  if ((c.res.headers.get("content-type") ?? "").startsWith("text/html")) c.header("Cache-Control", "no-store");
});

// 他サイトからのフォーム送信を拒否（403）。受け付けるのは BASE_URL（ローカル開発では LAN のアドレス）の Origin だけ
const sameOrigin: MiddlewareHandler<AppEnv> = (c, next) =>
  csrf({ origin: new URL(c.env.config.baseUrl).origin })(c, next);
app.use("*", sameOrigin);

// 会員登録（お名前・メールアドレス・電話番号）が済むまで、マイページなどは登録の画面（/onboarding）へ回す。
// 登録・変更の画面・本人確認・ログアウト・退会は対象外
const NEEDS_ONBOARDING = /^\/(mypage|link\/|unlink\/|passkeys\/|sessions\/)/;
app.use("*", async (c, next) => {
  if (!NEEDS_ONBOARDING.test(c.req.path)) return next();
  const s = await getSession(c);
  if (s && !onboarded(c.env.config, s.user)) {
    return c.redirect("/onboarding");
  }
  return next();
});

function render(
  c: C,
  title: string,
  body: v.Page["body"],
  opts: { passkey?: boolean; turnstile?: boolean; resend?: boolean; status?: 200 | 400 | 403 | 404 | 429 } = {},
) {
  if (opts.resend) c.set("csp", CSP_SCRIPT);
  if (opts.passkey) c.set("csp", CSP_PASSKEY);
  if (opts.turnstile) c.set("csp", CSP_TURNSTILE);
  return c.html(
    v.layout({
      title,
      app: c.env.config.appName,
      body,
      passkeyScript: opts.passkey,
      turnstile: opts.turnstile,
      resendScript: opts.resend,
    }),
    opts.status ?? 200,
  );
}

/**
 * Better Auth の応答の Set-Cookie を引き継いでリダイレクトする。
 * 別の Response を返すと、c に設定した Cookie と置き換わってしまうため c を通す。
 */
function redirectWithCookies(c: C, location: string, from?: Headers) {
  for (const cookie of from?.getSetCookie() ?? []) c.header("set-cookie", cookie, { append: true });
  return c.redirect(location);
}

/** 画面から Better Auth を呼ぶときのヘッダー。通知メールの地域表示に使う位置情報を付ける */
function authHeaders(c: C) {
  const headers = new Headers(c.req.raw.headers);
  // ヘッダーには ASCII しか入れられないため、エンコードして渡す（src/auth.ts で戻す）
  headers.set("x-app-region", encodeURIComponent(regionLabel(c.req.raw.cf) ?? ""));
  return headers;
}

/** ログイン中の会員。同じリクエストの中では1回だけ読む（会員登録の手続きの確認でも使うため） */
async function getSession(c: C): Promise<Session | null> {
  const cached = c.get("session");
  if (cached !== undefined) return cached;
  const s = await c.get("auth").api.getSession({ headers: c.req.raw.headers });
  c.set("session", s);
  return s;
}

/** SMS で確認済みの電話番号。無ければ null */
const phoneOf = (user: Session["user"]) => (user.phoneNumber && user.phoneNumberVerified ? user.phoneNumber : null);
const hasName = (user: Session["user"]) => Boolean(user.familyName && user.givenName);

/** 応答の JSON をスキーマで検査する。JSON でないときや形が違うときは null */
async function readJson<T>(res: Response, schema: z.ZodType<T>): Promise<T | null> {
  const parsed = schema.safeParse(
    await res
      .clone()
      .json()
      .catch(() => null),
  );
  return parsed.success ? parsed.data : null;
}

/** Better Auth のエラー応答。項目ごとに、文字列でなければ無いものとして扱う */
const apiErrorBody = z.object({
  code: z.string().optional().catch(undefined),
  message: z.string().optional().catch(undefined),
});
const apiError = async (res: Response) => (await readJson(res, apiErrorBody)) ?? {};

/** Better Auth が返す移動先（LINE・Google の画面）。失敗したときは null */
const redirectBody = z.object({ url: z.string().min(1) });
const redirectUrl = async (res: Response) => (res.ok ? ((await readJson(res, redirectBody))?.url ?? null) : null);

/** ルートの :provider{line|google} */
const providerSchema = z.enum(["line", "google"]);

const LOGIN_ERRORS: Record<string, string> = {
  access_denied: "ログインがキャンセルされました。もう一度お試しください。",
  account_not_linked: "同じメールアドレスの会員情報がすでにあります。前回と同じ方法でログインしてください。",
  "account not linked": "同じメールアドレスの会員情報がすでにあります。前回と同じ方法でログインしてください。",
  account_already_linked_to_different_user: "このアカウントは、すでに別の会員情報で使われています。",
  unable_to_link_account: "ログイン方法を追加できませんでした。もう一度お試しください。",
  session_expired: "ログインの有効期限が切れました。もう一度ログインしてください。",
};
const loginError = (code?: string | null) =>
  code ? (LOGIN_ERRORS[code] ?? "ログインできませんでした。もう一度お試しください。") : null;

const maskEmail = (email: string) => {
  const [local = "", domain = ""] = email.split("@");
  return `${local.slice(0, 2)}${"*".repeat(Math.max(1, local.length - 2))}@${domain}`;
};

// フォーム。値が無いときや文字列でないとき（ファイルなど）は空文字にする。形式の確認（isEmail など）は各画面で行う
const field = z.string().catch("");
const code = z.string().trim().catch("");
const emailField = z.string().trim().toLowerCase().catch("");
const turnstileToken = { "cf-turnstile-response": field };
const otpForm = z.object({ otp: code });
const emailForm = z.object({ email: emailField });
const phoneForm = z.object({ phone: field });
const nameForm = z.object({ familyName: field, givenName: field });

const readForm = async <T>(c: C, schema: z.ZodType<T>) => schema.parse(await c.req.parseBody());

const formatPhoneOrNull = (phone: string | null) => (phone ? formatPhone(phone) : null);

const isEmail = (s: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s) && s.length <= 254;

// ---------- 配信ファイル ----------

app.get("/assets/app.css", (c) =>
  c.body(v.CSS, 200, { "content-type": "text/css; charset=utf-8", "cache-control": "public, max-age=3600" }),
);
app.get("/assets/resend.js", (c) =>
  c.body(resendScript, 200, {
    "content-type": "text/javascript; charset=utf-8",
    "cache-control": "public, max-age=3600",
  }),
);
app.get("/assets/passkey.js", (c) =>
  c.body(passkeyScript, 200, {
    "content-type": "text/javascript; charset=utf-8",
    "cache-control": "public, max-age=3600",
  }),
);

// ---------- Better Auth ----------

app.on(["GET", "POST"], "/api/auth/*", (c) => c.get("auth").handler(c.req.raw));

app.get("/api/me", async (c) => {
  const s = await getSession(c);
  if (!s) return c.json({ error: "unauthorized" }, 401);
  return c.json({
    id: s.user.id,
    name: s.user.name,
    familyName: s.user.familyName ?? null,
    givenName: s.user.givenName ?? null,
    email: isPlaceholderEmail(s.user.email) ? null : s.user.email,
    emailVerified: Boolean(s.user.emailVerified),
    phoneNumber: phoneOf(s.user),
    phoneNumberVerified: phoneOf(s.user) !== null,
    // 会員登録（お名前・メールアドレス・電話番号）が済んでいるか。契約などの前に確かめる
    onboarded: onboarded(c.env.config, s.user),
    createdAt: s.user.createdAt,
  });
});

// ---------- ログイン ----------

app.get("/", async (c) => {
  if (await getSession(c)) return c.redirect("/mypage");
  const enabled = c.env.config.providers;
  return render(
    c,
    "ログイン・会員登録",
    v.loginBody({
      ...enabled,
      email: mailEnabled(c.env.config),
      phone: smsEnabled(c.env.config),
      error: loginError(c.req.query("error")),
      notice:
        c.req.query("done") === "deleted"
          ? "退会しました。ご利用ありがとうございました。"
          : c.req.query("done") === "cancelled"
            ? "会員登録を取り消しました。以前に登録した方法でログインしてください。"
            : null,
      termsUrl: c.env.config.termsUrl,
      privacyUrl: c.env.config.privacyUrl,
    }),
    { passkey: true },
  );
});

app.post("/login/:provider{line|google}", async (c) => {
  const provider = providerSchema.parse(c.req.param("provider"));
  if (!c.env.config.providers[provider]) return c.redirect("/");
  const res = await c.get("auth").api.signInSocial({
    body: { provider, callbackURL: "/mypage", errorCallbackURL: "/", requestSignUp: true },
    headers: c.req.raw.headers,
    asResponse: true,
  });
  const url = await redirectUrl(res);
  if (!url) return c.redirect("/?error=unknown");
  return redirectWithCookies(c, url, res.headers);
});

app.post("/logout", async (c) => {
  const res = await c.get("auth").api.signOut({ headers: c.req.raw.headers, asResponse: true });
  return redirectWithCookies(c, "/", res.headers);
});

// ---------- メールアドレスでのログイン ----------

// 確認コードの再送の間隔は、送るたびに延ばす（1回目の再送は30秒後、2回目は60秒後、それ以降は120秒後）。
// ふつうの再送は待たせず、連打だけを抑える。送信回数の上限（費用と迷惑の防止）は別に設ける。
const RESEND_GAPS = [30, 60, 120];
const OTP_EMAIL_LIMIT: Limit = { windowSec: 3600, max: 5, minGapSec: RESEND_GAPS };
const OTP_IP_LIMIT: Limit = { windowSec: 3600, max: 30 };
const OTP_COOKIE = "otp_email";

/**
 * コード送信の結果
 *   sent:   送った
 *   recent: 少し前に送ったばかりなので送らなかった（前のコードがまだ使える）
 *   error:  送れなかった（回数の上限・送信の失敗）。画面に出す文
 */
type SendResult = { kind: "sent" } | { kind: "recent" } | { kind: "error"; error: string };
const SENT: SendResult = { kind: "sent" };
const sendError = (r: SendResult) => (r.kind === "error" ? r.error : null);
/** 再送ボタンを押したあとの案内 */
const resendNotice = (r: SendResult) =>
  r.kind === "sent"
    ? "コードを再送しました。"
    : r.kind === "recent"
      ? "少し前に送ったコードがまだ使えます。届いていなければ、再送ボタンが押せるようになってからお試しください。"
      : null;

/** 時刻（日本時間の HH:MM） */
const hhmm = (sec: number) =>
  new Intl.DateTimeFormat("ja-JP", { timeZone: "Asia/Tokyo", hour: "2-digit", minute: "2-digit" }).format(
    new Date(Date.now() + sec * 1000),
  );

/** 送り先ごと・IPアドレスごとの回数制限をまとめて確かめ、送れるなら記録する */
async function throttle(c: C, checks: { key: string; limit: Limit }[]): Promise<SendResult> {
  for (const { key, limit } of checks) {
    const v = await check(c.env.DB, key, limit);
    if (v.ok) continue;
    if (v.reason === "gap") return { kind: "recent" };
    return { kind: "error", error: `送信回数の上限に達しました。${hhmm(v.retryAfterSec)}以降にお試しください。` };
  }
  for (const { key, limit } of checks) await record(c.env.DB, key, limit);
  return SENT;
}

const emailKey = async (email: string) => `otp:email:${await sha256(email)}`;
/** そのメールアドレスに次のコードを送れるまでの秒数（再送ボタンに出す） */
const emailWait = async (c: C, email: string) => waitSec(c.env.DB, await emailKey(email), OTP_EMAIL_LIMIT);

const turnstileBody = z.object({ success: z.boolean() });

async function verifyTurnstile(c: C, token: string): Promise<boolean> {
  const secret = c.env.secrets.turnstileSecretKey;
  if (!secret) return true;
  if (!token) return false;
  const body = new FormData();
  body.set("secret", secret);
  body.set("response", token);
  const ip = c.req.header("cf-connecting-ip");
  if (ip) body.set("remoteip", ip);
  const res = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", { method: "POST", body });
  return (await readJson(res, turnstileBody))?.success === true;
}

/** メールのコード送信の回数制限。メールアドレスごと・IPアドレスごと */
const otpThrottle = async (c: C, email: string) =>
  throttle(c, [
    { key: await emailKey(email), limit: OTP_EMAIL_LIMIT },
    { key: `otp:ip:${c.req.header("cf-connecting-ip") ?? "unknown"}`, limit: OTP_IP_LIMIT },
  ]);

async function sendLoginCode(c: C, email: string): Promise<SendResult> {
  const limited = await otpThrottle(c, email);
  if (limited.kind !== "sent") return limited;
  try {
    // 登録の有無にかかわらず同じ応答になる（未登録なら初回ログインで会員を作る）
    await c.get("auth").api.sendVerificationOTP({ body: { email, type: "sign-in" }, headers: c.req.raw.headers });
  } catch (e) {
    console.error("コード送信に失敗しました", e);
    return { kind: "error", error: "コードを送れませんでした。メールアドレスを確かめて、もう一度お試しください。" };
  }
  return SENT;
}

const otpCookieOpts = (c: C) =>
  ({ httpOnly: true, secure: c.env.config.secure, sameSite: "Lax", path: "/", maxAge: 600 }) as const;

app.get("/login/email", async (c) => {
  if (!mailEnabled(c.env.config)) return c.redirect("/");
  if (await getSession(c)) return c.redirect("/mypage");
  const turnstileSiteKey = c.env.config.turnstileSiteKey;
  const turnstile = Boolean(turnstileSiteKey);
  return render(c, "メールアドレスでログイン", v.emailEntryBody({ turnstileSiteKey }), { turnstile });
});

app.post("/login/email", async (c) => {
  if (!mailEnabled(c.env.config)) return c.redirect("/");
  const { email, "cf-turnstile-response": token } = await readForm(c, emailForm.extend(turnstileToken));
  const turnstileSiteKey = c.env.config.turnstileSiteKey;
  const turnstile = Boolean(turnstileSiteKey);
  const again = (error: string) =>
    render(c, "メールアドレスでログイン", v.emailEntryBody({ error, email, turnstileSiteKey }), {
      turnstile,
      status: 400,
    });
  if (!isEmail(email)) return again("メールアドレスの形式を確かめてください。");
  if (!(await verifyTurnstile(c, token))) {
    return again("確認が完了しませんでした。もう一度お試しください。");
  }
  // 少し前に送ったばかりなら送り直さず、そのコードを入力してもらう
  const error = sendError(await sendLoginCode(c, email));
  if (error) return again(error);
  await setSignedCookie(c, OTP_COOKIE, email, c.env.secrets.authSecret, otpCookieOpts(c));
  return c.redirect("/login/email/code");
});

async function otpEmail(c: C): Promise<string | null> {
  const value = await getSignedCookie(c, c.env.secrets.authSecret, OTP_COOKIE);
  return typeof value === "string" && isEmail(value) ? value : null;
}

const loginCodePage = async (c: C, email: string, error?: string | null, notice?: string | null) =>
  render(
    c,
    "ログインコードの入力",
    v.codeBody({
      heading: "ログインコードの入力",
      destination: maskEmail(email),
      action: "/login/email/verify",
      resendAction: "/login/email/resend",
      resendWait: await emailWait(c, email),
      backHref: "/login/email",
      error,
      notice,
    }),
    { status: error ? 400 : 200, resend: true },
  );

app.get("/login/email/code", async (c) => {
  const email = await otpEmail(c);
  if (!email) return c.redirect("/login/email");
  const notice =
    c.req.query("from") === "phone"
      ? "電話番号を確認しました。新しい端末からのログインのため、登録済みのメールアドレスにも確認コードを送りました。"
      : null;
  return loginCodePage(c, email, null, notice);
});

app.post("/login/email/resend", async (c) => {
  const email = await otpEmail(c);
  if (!email) return c.redirect("/login/email");
  const r = await sendLoginCode(c, email);
  return loginCodePage(c, email, sendError(r), resendNotice(r));
});

const INVALID_OTP = "コードが違います。もう一度入力してください。";
const OTP_ERRORS: Record<string, string> = {
  INVALID_OTP,
  TOO_MANY_ATTEMPTS: "3回間違えたため、このコードは使えなくなりました。コードを再送してください。",
  OTP_EXPIRED: "コードの有効期限（5分）が切れました。コードを再送してください。",
};
const otpError = (code?: string) => (code && OTP_ERRORS[code]) || "確認できませんでした。コードを再送してください。";

app.post("/login/email/verify", async (c) => {
  const email = await otpEmail(c);
  if (!email) return c.redirect("/login/email");
  const { otp } = await readForm(c, otpForm);
  if (!/^\d{6}$/.test(otp)) return loginCodePage(c, email, "6桁の数字を入力してください。");
  const res = await c
    .get("auth")
    .api.signInEmailOTP({ body: { email, otp }, headers: authHeaders(c), asResponse: true });
  if (!res.ok) return loginCodePage(c, email, otpError((await apiError(res)).code));
  deleteCookie(c, OTP_COOKIE, { path: "/", secure: c.env.config.secure });
  return redirectWithCookies(c, "/mypage", res.headers);
});

// ---------- 電話番号（SMS）でのログイン ----------
//
// 電話番号は解約後にほかの人へ割り当て直されることがあるため、SMS のコードだけで入れるのは
// 以前この会員でログインしたことのある端末に限る。新しい端末（機種変更後など）では、
// SMS のコードを確かめたうえで、登録済みのメールアドレスにもコードを送って確かめる。

// SMS は1通ごとに費用がかかるため、1時間の上限に加えて1日の上限も設ける
const SMS_PHONE_LIMIT: Limit = { windowSec: 3600, max: 5, minGapSec: RESEND_GAPS };
const SMS_PHONE_DAY_LIMIT: Limit = { windowSec: 86400, max: 10 };
const SMS_IP_LIMIT: Limit = { windowSec: 3600, max: 30 };
const PHONE_COOKIE = "otp_phone";

/** SMS 送信の回数制限。電話番号ごと（1時間・1日）・IPアドレスごと */
async function smsThrottle(c: C, phone: string): Promise<SendResult> {
  const hash = await sha256(phone);
  return throttle(c, [
    { key: `sms:phone:${hash}`, limit: SMS_PHONE_LIMIT },
    { key: `sms:phone-day:${hash}`, limit: SMS_PHONE_DAY_LIMIT },
    { key: `sms:ip:${c.req.header("cf-connecting-ip") ?? "unknown"}`, limit: SMS_IP_LIMIT },
  ]);
}

/** その電話番号に次のコードを送れるまでの秒数（再送ボタンに出す） */
async function phoneWait(c: C, phone: string): Promise<number> {
  const hash = await sha256(phone);
  return Math.max(
    await waitSec(c.env.DB, `sms:phone:${hash}`, SMS_PHONE_LIMIT),
    await waitSec(c.env.DB, `sms:phone-day:${hash}`, SMS_PHONE_DAY_LIMIT),
  );
}

type PhoneOwner = { id: string; email: string; emailVerified: number };

/** その電話番号を確認済みで登録している会員 */
const phoneOwner = (c: C, phone: string) =>
  c.env.DB.prepare(
    'SELECT "id", "email", "emailVerified" FROM "user" WHERE "phoneNumber" = ? AND "phoneNumberVerified" = 1',
  )
    .bind(phone)
    .first<PhoneOwner>();

/**
 * SMS で確認コードを送る（送信は Better Auth の電話番号プラグイン → src/sms.ts）。
 * onlyRegistered なら、登録されていない番号には送らない（費用と迷惑の防止。画面の応答は同じにする）
 */
async function sendSmsCode(c: C, phone: string, opts: { onlyRegistered?: boolean } = {}): Promise<SendResult> {
  const limited = await smsThrottle(c, phone);
  if (limited.kind !== "sent") return limited;
  if (opts.onlyRegistered && !(await phoneOwner(c, phone))) return SENT;
  try {
    await c.get("auth").api.sendPhoneNumberOTP({ body: { phoneNumber: phone }, headers: c.req.raw.headers });
  } catch (e) {
    console.error("SMS の送信に失敗しました", e);
    return { kind: "error", error: "コードを送れませんでした。電話番号を確かめて、もう一度お試しください。" };
  }
  return SENT;
}

/** SMS のコードの誤り。登録されていない番号でも「コードが違います」と同じにする */
const smsOtpError = (code?: string) =>
  code === "OTP_NOT_FOUND" || code === "PHONE_NUMBER_NOT_EXIST" ? INVALID_OTP : otpError(code);

async function cookiePhone(c: C, name: string): Promise<string | null> {
  const value = await getSignedCookie(c, c.env.secrets.authSecret, name);
  return typeof value === "string" ? normalizePhone(value) : null;
}

/** この端末（端末の識別 Cookie）で、その会員が以前ログインしたことがあるか */
async function isKnownDevice(c: C, userId: string): Promise<boolean> {
  const raw = c.req.header("cookie")?.match(new RegExp(`(?:^|;\\s*)${deviceCookieName(c.env.config)}=([^;]+)`))?.[1];
  if (!raw) return false;
  const row = await c.env.DB.prepare('SELECT 1 AS "ok" FROM "knownDevice" WHERE "userId" = ? AND "deviceIdHash" = ?')
    .bind(userId, await sha256(decodeURIComponent(raw)))
    .first<{ ok: number }>();
  return Boolean(row);
}

const PHONE_INVALID = "携帯電話の番号（070・080・090 で始まる11桁）を入力してください。";

const phoneLoginEntry = (c: C, error?: string | null, phone?: string) => {
  const turnstileSiteKey = c.env.config.turnstileSiteKey;
  const turnstile = Boolean(turnstileSiteKey);
  return render(
    c,
    "電話番号でログイン",
    v.phoneEntryBody({
      heading: "電話番号でログイン",
      lead: "登録済みの携帯電話番号を入力してください。SMS で6桁のログインコードを送ります。",
      action: "/login/phone",
      backHref: "/",
      error,
      phone,
      turnstileSiteKey,
    }),
    { turnstile, status: error ? 400 : 200 },
  );
};

const phoneLoginCode = async (c: C, phone: string, error?: string | null, notice?: string | null) =>
  render(
    c,
    "ログインコードの入力",
    v.codeBody({
      heading: "ログインコードの入力",
      destination: maskPhone(phone),
      channel: "sms",
      action: "/login/phone/verify",
      resendAction: "/login/phone/resend",
      resendWait: await phoneWait(c, phone),
      backHref: "/login/phone",
      error,
      notice,
    }),
    { status: error ? 400 : 200, resend: true },
  );

app.get("/login/phone", async (c) => {
  if (!smsEnabled(c.env.config)) return c.redirect("/");
  if (await getSession(c)) return c.redirect("/mypage");
  return phoneLoginEntry(c);
});

app.post("/login/phone", async (c) => {
  if (!smsEnabled(c.env.config)) return c.redirect("/");
  const { phone: input, "cf-turnstile-response": token } = await readForm(c, phoneForm.extend(turnstileToken));
  const phone = normalizePhone(input);
  if (!phone) return phoneLoginEntry(c, PHONE_INVALID, input);
  if (!(await verifyTurnstile(c, token))) {
    return phoneLoginEntry(c, "確認が完了しませんでした。もう一度お試しください。", input);
  }
  const error = sendError(await sendSmsCode(c, phone, { onlyRegistered: true }));
  if (error) return phoneLoginEntry(c, error, input);
  await setSignedCookie(c, PHONE_COOKIE, phone, c.env.secrets.authSecret, otpCookieOpts(c));
  return c.redirect("/login/phone/code");
});

app.get("/login/phone/code", async (c) => {
  const phone = await cookiePhone(c, PHONE_COOKIE);
  if (!phone) return c.redirect("/login/phone");
  return phoneLoginCode(c, phone);
});

app.post("/login/phone/resend", async (c) => {
  const phone = await cookiePhone(c, PHONE_COOKIE);
  if (!phone) return c.redirect("/login/phone");
  const r = await sendSmsCode(c, phone, { onlyRegistered: true });
  return phoneLoginCode(c, phone, sendError(r), resendNotice(r));
});

app.post("/login/phone/verify", async (c) => {
  const phone = await cookiePhone(c, PHONE_COOKIE);
  if (!phone) return c.redirect("/login/phone");
  const { otp } = await readForm(c, otpForm);
  if (!/^\d{6}$/.test(otp)) return phoneLoginCode(c, phone, "6桁の数字を入力してください。");
  const owner = await phoneOwner(c, phone);
  const known = owner ? await isKnownDevice(c, owner.id) : false;
  // 以前ログインした端末なら、SMS のコードだけでログインする（Better Auth がセッションを作る）
  const res = await c.get("auth").api.verifyPhoneNumber({
    body: { phoneNumber: phone, code: otp, disableSession: !known },
    headers: authHeaders(c),
    asResponse: true,
  });
  if (!res.ok) return phoneLoginCode(c, phone, smsOtpError((await apiError(res)).code));
  deleteCookie(c, PHONE_COOKIE, { path: "/", secure: c.env.config.secure });
  if (known) return redirectWithCookies(c, "/mypage", res.headers);

  // 新しい端末: 登録済みのメールアドレスにもコードを送り、メールのコードでのログインに進む
  if (!owner || !mailEnabled(c.env.config) || !owner.emailVerified || isPlaceholderEmail(owner.email)) {
    return render(
      c,
      "ログインできませんでした",
      v.messageBody({
        heading: "ログインできませんでした",
        text: "新しい端末からは、電話番号だけではログインできません。LINE・Google・メールアドレスなど、ほかの登録済みの方法でログインしてください。",
        href: "/",
        link: "ログイン画面へ",
      }),
      { status: 400 },
    );
  }
  const error = sendError(await sendLoginCode(c, owner.email));
  await setSignedCookie(c, OTP_COOKIE, owner.email, c.env.secrets.authSecret, otpCookieOpts(c));
  if (error) return loginCodePage(c, owner.email, error);
  return c.redirect("/login/email/code?from=phone");
});

// ---------- 会員登録（お名前・メールアドレス・電話番号） ----------
//
// LINE・Google・メールアドレスのどれで登録しても、ログインのあとにこの2画面で必須の情報をそろえる。
//   /onboarding        足りない項目だけを1画面で入力する（Google のお名前は下書きとして入れる）
//   /onboarding/verify メールと SMS に届いたコードを1画面でまとめて入力する
// そろうまではマイページなどを開けない（上の NEEDS_ONBOARDING）。すでにいる会員も、足りない項目だけ求める。

/** 登録が必要な項目 */
function missing(config: AppConfig, user: Session["user"]) {
  return {
    name: !hasName(user),
    email: mailEnabled(config) && !canUseEmailLogin(config, user),
    // 本番の SMS 送信サービスが決まるまでは、SMS_TRANSPORT が空なら電話番号の登録を求めない（src/sms.ts）
    phone: smsEnabled(config) && !phoneOf(user),
  };
}

const onboarded = (config: AppConfig, user: Session["user"]) => {
  const m = missing(config, user);
  return !m.name && !m.email && !m.phone;
};

/** 作ったばかり（24時間以内）の会員情報か。「登録をやめる」で削除してよいのはこの場合だけ */
const isNewAccount = (user: Session["user"]) => Date.now() - new Date(user.createdAt).getTime() < 24 * 3600_000;

/** 確認待ちのメールアドレス・電話番号（入力画面から確認画面へ渡す） */
const ONBOARD_COOKIE = "onboard";
const pendingSchema = z.object({
  uid: z.string(),
  email: z.string().optional(),
  phone: z.string().optional(),
  phoneTaken: z.boolean().optional(),
  emailAt: z.number().optional(),
  phoneAt: z.number().optional(),
});
type Pending = z.infer<typeof pendingSchema>;

/** 入力を直して送り直したとき、送り先が同じで、前のコードがまだ使えるなら送り直さない（有効期限5分のうち4分まで） */
const REUSE_CODE_MS = 4 * 60_000;
/** まだ使えるコードを送った時刻。使えなければ undefined */
const reusableAt = (at: number | undefined) => (at !== undefined && Date.now() - at < REUSE_CODE_MS ? at : undefined);

async function readPending(c: C, uid: string): Promise<Pending | null> {
  const raw = await getSignedCookie(c, c.env.secrets.authSecret, ONBOARD_COOKIE);
  if (typeof raw !== "string") return null;
  try {
    const p = pendingSchema.safeParse(JSON.parse(raw));
    return p.success && p.data.uid === uid ? p.data : null;
  } catch {
    return null;
  }
}

/** Google の ID トークンのお名前。文字列かどうかは cleanName が確かめるので、ここでは値を問わない（無くてもよい） */
const idTokenNames = z.object({ family_name: z.unknown().optional(), given_name: z.unknown().optional() });

/** Google の ID トークン（ログイン時に保存したもの）から、お名前の下書きを取り出す */
async function googleNameHint(c: C, userId: string): Promise<v.NameValues | null> {
  const row = await c.env.DB.prepare(
    'SELECT "idToken" FROM "account" WHERE "userId" = ? AND "providerId" = ? AND "idToken" IS NOT NULL',
  )
    .bind(userId, "google")
    .first<{ idToken: string }>();
  const payload = row?.idToken.split(".")[1];
  if (!payload) return null;
  try {
    const json = idTokenNames.parse(
      JSON.parse(
        new TextDecoder().decode(
          Uint8Array.from(atob(payload.replace(/-/g, "+").replace(/_/g, "/")), (ch) => ch.charCodeAt(0)),
        ),
      ),
    );
    const familyName = cleanName(json.family_name);
    const givenName = cleanName(json.given_name);
    return familyName && givenName ? { familyName, givenName } : null;
  } catch {
    return null;
  }
}

async function registerPage(c: C, s: Session, values: v.RegisterView["values"] = {}, errors: string[] = []) {
  const m = missing(c.env.config, s.user);
  let prefilled = false;
  if (m.name && !values.familyName && !values.givenName) {
    const hint = await googleNameHint(c, s.user.id);
    if (hint) {
      Object.assign(values, hint);
      prefilled = true;
    }
  }
  return render(
    c,
    "会員情報の登録",
    v.registerBody({
      needName: m.name,
      needEmail: m.email,
      needPhone: m.phone,
      values,
      verifiedEmail: canUseEmailLogin(c.env.config, s.user) ? s.user.email : null,
      verifiedPhone: formatPhoneOrNull(phoneOf(s.user)),
      prefilled,
      errors,
      canCancel: isNewAccount(s.user),
    }),
    { status: errors.length ? 400 : 200 },
  );
}

async function verifyPage(c: C, s: Session, pending: Pending, errors: string[] = [], notice: string | null = null) {
  const m = missing(c.env.config, s.user);
  const email = m.email && pending.email ? pending.email : null;
  const phone = m.phone && pending.phone ? pending.phone : null;
  return render(
    c,
    "確認コードの入力",
    v.registerVerifyBody({
      email: email ? maskEmail(email) : null,
      phone: phone ? maskPhone(phone) : null,
      emailWait: email ? await emailWait(c, email) : 0,
      phoneWait: phone ? await phoneWait(c, phone) : 0,
      phoneTaken: m.phone && pending.phoneTaken,
      errors,
      notice,
      canCancel: isNewAccount(s.user),
    }),
    { status: errors.length ? 400 : 200, resend: true },
  );
}

app.get("/onboarding", async (c) => {
  const s = await getSession(c);
  if (!s) return c.redirect("/");
  if (onboarded(c.env.config, s.user)) return c.redirect("/mypage");
  const pending = await readPending(c, s.user.id);
  return registerPage(c, s, { email: pending?.email, phone: pending?.phone ? formatPhone(pending.phone) : undefined });
});

app.post("/onboarding", async (c) => {
  const s = await requireFresh(c, "/onboarding", "会員情報の登録");
  if (s instanceof Response) return s;
  const m = missing(c.env.config, s.user);
  const values = await readForm(c, nameForm.extend(emailForm.shape).extend(phoneForm.shape));
  // 入力の誤りは、まとめて1回で知らせる
  const errors: string[] = [];
  const familyName = cleanName(values.familyName);
  const givenName = cleanName(values.givenName);
  if (m.name && (!familyName || !givenName)) errors.push("姓と名を、それぞれ30文字以内で入力してください。");
  if (m.email) {
    if (!isEmail(values.email)) errors.push("メールアドレスの形式を確かめてください。");
    else {
      // ほかの会員が使っているアドレスには確認コードが送られないため、ここで知らせる
      const taken = await c.env.DB.prepare('SELECT 1 AS "ok" FROM "user" WHERE lower("email") = ? AND "id" != ?')
        .bind(values.email, s.user.id)
        .first<{ ok: number }>();
      if (taken) {
        errors.push(
          isNewAccount(s.user)
            ? "このメールアドレスは、すでに会員登録されています。以前に登録した方は「登録をやめる」を押してから、そのメールアドレスでログインしてください。"
            : "このメールアドレスは、すでに別の会員情報で使われています。",
        );
      }
    }
  }
  const phone = m.phone ? normalizePhone(values.phone) : null;
  if (m.phone && !phone) errors.push(PHONE_INVALID);
  if (errors.length) return registerPage(c, s, values, errors);

  // お名前は確認コードがいらないので、先に保存する
  if (m.name && familyName && givenName) await saveName(c, s.user.id, familyName, givenName);

  // 確認コードを送る（メールアドレスの登録は Better Auth のメールアドレス変更の仕組みを使う）。
  // 「入力した内容を直す」から戻ってきて送り先が変わっていなければ、届いているコードをそのまま使う
  const prev = await readPending(c, s.user.id);
  const pending: Pending = { uid: s.user.id };
  if (m.email) {
    const reuse = prev?.email === values.email ? reusableAt(prev.emailAt) : undefined;
    if (reuse !== undefined) pending.emailAt = reuse;
    else {
      const error = sendError(await sendChangeCode(c, values.email));
      if (error) return registerPage(c, s, values, [error]);
      pending.emailAt = Date.now();
    }
    pending.email = values.email;
  }
  if (m.phone && phone) {
    const reuse = prev?.phone === phone ? reusableAt(prev.phoneAt) : undefined;
    if (reuse !== undefined) pending.phoneAt = reuse;
    else {
      const error = sendError(await sendSmsCode(c, phone));
      if (error) return registerPage(c, s, values, [error]);
      pending.phoneAt = Date.now();
    }
    pending.phone = phone;
    pending.phoneTaken = Boolean(
      await c.env.DB.prepare('SELECT 1 AS "ok" FROM "user" WHERE "phoneNumber" = ? AND "id" != ?')
        .bind(phone, s.user.id)
        .first(),
    );
  }
  if (!pending.email && !pending.phone) return c.redirect("/mypage?done=registered");
  await setSignedCookie(c, ONBOARD_COOKIE, JSON.stringify(pending), c.env.secrets.authSecret, otpCookieOpts(c));
  return c.redirect("/onboarding/verify");
});

app.get("/onboarding/verify", async (c) => {
  const s = await getSession(c);
  if (!s) return c.redirect("/");
  const pending = await readPending(c, s.user.id);
  if (!pending) return c.redirect("/onboarding");
  return verifyPage(c, s, pending);
});

app.post("/onboarding/resend", async (c) => {
  const s = await requireFresh(c, "/onboarding", "会員情報の登録");
  if (s instanceof Response) return s;
  const pending = await readPending(c, s.user.id);
  if (!pending) return c.redirect("/onboarding");
  const { target } = await readForm(c, z.object({ target: field }));
  let r: SendResult | null = null;
  if (target === "email" && pending.email) r = await sendChangeCode(c, pending.email);
  if (target === "phone" && pending.phone) r = await sendSmsCode(c, pending.phone);
  if (!r) return c.redirect("/onboarding/verify");
  if (r.kind === "sent") {
    // 送った時刻を残す（入力を直したときに、このコードを使い続けるため）
    if (target === "email") pending.emailAt = Date.now();
    else pending.phoneAt = Date.now();
    await setSignedCookie(c, ONBOARD_COOKIE, JSON.stringify(pending), c.env.secrets.authSecret, otpCookieOpts(c));
  }
  const error = sendError(r);
  return verifyPage(c, s, pending, error ? [error] : [], resendNotice(r));
});

app.post("/onboarding/verify", async (c) => {
  const s = await requireFresh(c, "/onboarding", "会員情報の登録");
  if (s instanceof Response) return s;
  const pending = await readPending(c, s.user.id);
  if (!pending) return c.redirect("/onboarding");
  const m = missing(c.env.config, s.user);
  const form = await readForm(c, z.object({ smsOtp: code, emailOtp: code }));
  const errors: string[] = [];
  const confirmed: string[] = [];

  // 電話番号: コードを確かめ、ほかの会員に登録されていれば付け替える
  if (m.phone && pending.phone) {
    const otp = form.smsOtp;
    if (!/^\d{6}$/.test(otp)) errors.push("SMS のコード（6桁の数字）を入力してください。");
    else {
      const res = await c
        .get("auth")
        .api.consumePhoneNumberOTP({ body: { phoneNumber: pending.phone, code: otp }, asResponse: true });
      if (res.ok) {
        await applyPhone(c, s.user, pending.phone);
        confirmed.push("電話番号");
      } else errors.push(`SMS のコード：${smsOtpError((await apiError(res)).code)}`);
    }
  }
  // メールアドレス: コードを確かめて登録する
  if (m.email && pending.email) {
    const otp = form.emailOtp;
    if (!/^\d{6}$/.test(otp)) errors.push("メールのコード（6桁の数字）を入力してください。");
    else {
      const res = await c.get("auth").api.changeEmailEmailOTP({
        body: { newEmail: pending.email, otp },
        headers: c.req.raw.headers,
        asResponse: true,
      });
      if (res.ok) {
        for (const cookie of res.headers.getSetCookie()) c.header("set-cookie", cookie, { append: true });
        confirmed.push("メールアドレス");
      } else {
        const err = await apiError(res);
        errors.push(
          err.message === "Email already in use"
            ? "このメールアドレスは、すでに別の会員情報で使われています。"
            : `メールのコード：${otpError(err.code)}`,
        );
      }
    }
  }
  if (errors.length) {
    // 確認できたほうは登録済みになるので、残りだけを入力し直してもらう
    c.set("session", undefined);
    const fresh = (await getSession(c)) ?? s;
    return verifyPage(c, fresh, pending, errors, confirmed.length ? `${confirmed.join("と")}を確認しました。` : null);
  }
  deleteCookie(c, ONBOARD_COOKIE, { path: "/", secure: c.env.config.secure });
  return c.redirect("/mypage?done=registered");
});

// 登録をやめる（間違えて別の方法で登録した場合など）。作ったばかりで、登録が済んでいない会員情報だけ削除する
app.post("/onboarding/cancel", async (c) => {
  const s = await requireFresh(c, "/onboarding", "会員登録の取り消し");
  if (s instanceof Response) return s;
  if (onboarded(c.env.config, s.user) || !isNewAccount(s.user)) return c.redirect("/onboarding");
  const res = await c.get("auth").api.deleteUser({ body: {}, headers: c.req.raw.headers, asResponse: true });
  if (!res.ok) {
    console.error("登録の取り消しに失敗しました", res.status, await res.text());
    return c.redirect("/onboarding");
  }
  deleteCookie(c, ONBOARD_COOKIE, { path: "/", secure: c.env.config.secure });
  return redirectWithCookies(c, "/?done=cancelled", res.headers);
});

// ---------- お名前の変更 ----------

/** 姓・名。全角英数などは NFKC でそろえ、制御文字は受け付けない */
function cleanName(value: unknown): string | null {
  const s = (typeof value === "string" ? value : "").normalize("NFKC").trim().replace(/\s+/g, " ");
  if (!s || s.length > 30 || /[\p{Cc}<>]/u.test(s)) return null;
  return s;
}

async function saveName(c: C, userId: string, familyName: string, givenName: string) {
  await c.env.DB.prepare(
    'UPDATE "user" SET "familyName" = ?, "givenName" = ?, "name" = ?, "updatedAt" = ? WHERE "id" = ?',
  )
    .bind(familyName, givenName, `${familyName} ${givenName}`, new Date().toISOString(), userId)
    .run();
}

app.get("/profile", async (c) => {
  const s = await requireFresh(c, "/profile", "お名前の変更");
  if (s instanceof Response) return s;
  return render(
    c,
    "お名前の変更",
    v.profileBody({
      values: { familyName: s.user.familyName ?? "", givenName: s.user.givenName ?? "" },
      backHref: "/mypage",
    }),
  );
});

app.post("/profile", async (c) => {
  const s = await requireFresh(c, "/profile", "お名前の変更");
  if (s instanceof Response) return s;
  const raw = await readForm(c, nameForm);
  const familyName = cleanName(raw.familyName);
  const givenName = cleanName(raw.givenName);
  if (!familyName || !givenName) {
    return render(
      c,
      "お名前の変更",
      v.profileBody({ values: raw, error: "姓と名を、それぞれ30文字以内で入力してください。", backHref: "/mypage" }),
      { status: 400 },
    );
  }
  await saveName(c, s.user.id, familyName, givenName);
  return c.redirect("/mypage?done=profile");
});

// ---------- マイページ ----------

type AccountRow = { id: string; providerId: string; accountId: string };

async function loadAccounts(c: C): Promise<AccountRow[]> {
  return c.get("auth").api.listUserAccounts({ headers: c.req.raw.headers });
}

/** メールのコードでログインできる状態か（送信が設定済みで、確認済みの実アドレスがある） */
const canUseEmailLogin = (config: AppConfig, user: Session["user"]) =>
  mailEnabled(config) && Boolean(user.emailVerified) && !isPlaceholderEmail(user.email);

/** その会員がほかのログイン方法を残せるか（最後のログイン方法は外せない） */
function canRemove(config: AppConfig, user: Session["user"], accounts: AccountRow[], providerId: string) {
  const enabled = (id: string) => {
    const p = providerSchema.safeParse(id);
    return p.success && config.providers[p.data];
  };
  const others = accounts.filter((a) => a.providerId !== providerId && enabled(a.providerId)).length;
  return others + (canUseEmailLogin(config, user) ? 1 : 0) >= 1;
}

const NOTICES: Record<string, string> = {
  linked: "ログイン方法を追加しました。",
  unlinked: "ログイン方法を解除しました。",
  passkey: "顔・指紋でログインできるようにしました。",
  "passkey-deleted": "パスキーを削除しました。",
  email: "メールアドレスを登録しました。",
  phone: "電話番号を登録しました。",
  profile: "お名前を変更しました。",
  registered:
    "会員登録が完了しました。「顔・指紋でログインできるようにする」を押すと、次回から簡単にログインできます。",
  revoked: "ほかの端末をログアウトしました。",
};

app.get("/mypage", async (c) => {
  const s = await getSession(c);
  if (!s) return c.redirect("/");
  const { user, session } = s;
  const enabled = c.env.config.providers;
  const accounts = await loadAccounts(c);
  const passkeys = await c.env.DB.prepare(
    'SELECT "id", "name", "createdAt", "backedUp" FROM "passkey" WHERE "userId" = ? ORDER BY "createdAt"',
  )
    .bind(user.id)
    .all<{ id: string; name: string | null; createdAt: string; backedUp: number }>();
  // Better Auth の list-sessions はログイン直後しか使えないため、D1 を直接読む
  const sessions = await c.env.DB.prepare(
    'SELECT "id", "userAgent", "updatedAt" FROM "session" WHERE "userId" = ? AND "expiresAt" > ? ORDER BY "updatedAt" DESC',
  )
    .bind(user.id, new Date().toISOString())
    .all<{ id: string; userAgent: string | null; updatedAt: string }>();
  const deviceId = c.req
    .header("cookie")
    ?.match(new RegExp(`(?:^|;\\s*)${deviceCookieName(c.env.config)}=([^;]+)`))?.[1];
  const currentHash = deviceId ? await sha256(decodeURIComponent(deviceId)) : "";
  const newDevices = await c.env.DB.prepare(
    'SELECT "label", "notifiedAt" FROM "knownDevice" WHERE "userId" = ? AND "notifiedAt" > ? AND "deviceIdHash" != ? ORDER BY "notifiedAt" DESC LIMIT 5',
  )
    .bind(user.id, new Date(Date.now() - 7 * 864e5).toISOString(), currentHash)
    .all<{ label: string; notifiedAt: string }>();

  const methods: v.MethodRow[] = [];
  for (const [id, name] of [
    ["line", "LINE"],
    ["google", "Google"],
  ] as const) {
    const linked = accounts.some((a) => a.providerId === id);
    if (!enabled[id] && !linked) continue;
    methods.push(
      linked
        ? {
            name,
            status: "登録済み",
            action: canRemove(c.env.config, user, accounts, id)
              ? { href: `/unlink/${id}`, label: "解除", danger: true }
              : undefined,
          }
        : { name, status: "未登録", action: enabled[id] ? { href: `/link/${id}`, label: "登録する" } : undefined },
    );
  }
  if (mailEnabled(c.env.config)) {
    methods.push(
      canUseEmailLogin(c.env.config, user)
        ? { name: "メールアドレス", status: "登録済み", action: { href: "/email/change", label: "変更" } }
        : { name: "メールアドレス", status: "未登録", action: { href: "/email/change", label: "登録する" } },
    );
  }
  const phone = phoneOf(user);
  if (smsEnabled(c.env.config)) {
    methods.push(
      phone
        ? {
            name: "電話番号（SMS）",
            status: `登録済み（${maskPhone(phone)}）`,
            action: { href: "/phone/change", label: "変更" },
          }
        : { name: "電話番号（SMS）", status: "未登録", action: { href: "/phone/change", label: "登録する" } },
    );
  }

  return render(
    c,
    "マイページ",
    v.mypageBody({
      name: user.familyName && user.givenName ? `${user.familyName} ${user.givenName}` : user.name,
      email: isPlaceholderEmail(user.email) ? null : user.email,
      phone: formatPhoneOrNull(phone),
      createdAt: formatJst(new Date(user.createdAt)).replace(/\s*\d{1,2}:\d{2}$/, ""),
      methods,
      passkeys: passkeys.results.map((p) => ({
        id: p.id,
        name: p.name || "パスキー",
        createdAt: formatJst(new Date(p.createdAt)).replace(/\s*\d{1,2}:\d{2}$/, ""),
        singleDevice: !p.backedUp,
      })),
      canAddPasskey: true,
      sessions: sessions.results.map((r) => ({
        label: deviceLabel(r.userAgent),
        lastUsed: formatJst(new Date(r.updatedAt)),
        current: r.id === session.id,
      })),
      newDevices: newDevices.results.map((d) => ({ label: d.label, when: formatJst(new Date(d.notifiedAt)) })),
      notice: NOTICES[c.req.query("done") ?? ""] ?? null,
      error: c.req.query("error") ? loginError(c.req.query("error")) : null,
    }),
  );
});

app.post("/sessions/revoke-others", async (c) => {
  if (!(await getSession(c))) return c.redirect("/");
  await c.get("auth").api.revokeOtherSessions({ headers: c.req.raw.headers });
  return c.redirect("/mypage?done=revoked");
});

// ---------- 再認証（重要操作の前の本人確認） ----------

const INTENT_COOKIE = "reauth_intent";
const intentSchema = z.object({
  ret: z.string(),
  purpose: z.string(),
  uid: z.string(),
  sid: z.string(),
  exp: z.number(),
});
type Intent = z.infer<typeof intentSchema>;

/** 戻り先として受け付けるパス（オープンリダイレクト防止） */
const RETURN_PATHS = [
  /^\/link\/(line|google)$/,
  /^\/unlink\/(line|google)$/,
  /^\/passkeys\/add$/,
  /^\/passkeys\/[A-Za-z0-9_-]+\/delete$/,
  /^\/email\/change$/,
  /^\/phone\/change$/,
  /^\/profile$/,
  /^\/onboarding$/,
  /^\/account\/delete$/,
];

async function readIntent(c: C): Promise<Intent | null> {
  const raw = await getSignedCookie(c, c.env.secrets.authSecret, INTENT_COOKIE);
  if (typeof raw !== "string") return null;
  try {
    const parsed = intentSchema.safeParse(JSON.parse(raw));
    if (!parsed.success) return null;
    const intent = parsed.data;
    if (intent.exp < Date.now() || !RETURN_PATHS.some((r) => r.test(intent.ret))) return null;
    return intent;
  } catch {
    return null;
  }
}

/**
 * 重要操作の入口。ログインから10分以内ならセッションを返す。
 * 過ぎていれば続きの操作を Cookie に保存し、本人確認画面へ転送する。
 */
async function requireFresh(c: C, ret: string, purpose: string): Promise<Session | Response> {
  const s = await getSession(c);
  if (!s) return c.redirect("/");
  if (isFresh(s.session.createdAt)) return s;
  const intent: Intent = { ret, purpose, uid: s.user.id, sid: s.session.id, exp: Date.now() + FRESH_AGE_SEC * 1000 };
  await setSignedCookie(c, INTENT_COOKIE, JSON.stringify(intent), c.env.secrets.authSecret, {
    httpOnly: true,
    secure: c.env.config.secure,
    sameSite: "Lax",
    path: "/",
    maxAge: FRESH_AGE_SEC,
  });
  return c.redirect("/reauth");
}

const clearIntent = (c: C) => deleteCookie(c, INTENT_COOKIE, { path: "/", secure: c.env.config.secure });

async function reauthMethods(c: C, s: Session) {
  const enabled = c.env.config.providers;
  const phone = phoneOf(s.user);
  const accounts = await loadAccounts(c);
  const passkeys = await c.env.DB.prepare('SELECT COUNT(*) AS "n" FROM "passkey" WHERE "userId" = ?')
    .bind(s.user.id)
    .first<{ n: number }>();
  return {
    passkey: (passkeys?.n ?? 0) > 0,
    line: enabled.line && accounts.some((a) => a.providerId === "line"),
    google: enabled.google && accounts.some((a) => a.providerId === "google"),
    email: canUseEmailLogin(c.env.config, s.user) ? s.user.email : null,
    phone: smsEnabled(c.env.config) && phone ? maskPhone(phone) : null,
  };
}

const REAUTH_ERRORS: Record<string, string> = {
  access_denied: "本人確認がキャンセルされました。",
  signup_disabled: "登録されていないアカウントです。この会員に登録済みの方法を選んでください。",
  "signup disabled": "登録されていないアカウントです。この会員に登録済みの方法を選んでください。",
  stale: "本人確認が完了していません。もう一度お試しください。",
};

app.get("/reauth", async (c) => {
  const s = await getSession(c);
  if (!s) return c.redirect("/");
  const intent = await readIntent(c);
  if (!intent) return c.redirect("/mypage");
  const code = c.req.query("error");
  return render(
    c,
    "本人確認",
    v.reauthBody({
      purpose: intent.purpose,
      ...(await reauthMethods(c, s)),
      error: code ? (REAUTH_ERRORS[code] ?? "本人確認ができませんでした。もう一度お試しください。") : null,
    }),
    { passkey: true },
  );
});

app.get("/reauth/cancel", (c) => {
  clearIntent(c);
  return c.redirect("/mypage");
});

app.post("/reauth/:provider{line|google}", async (c) => {
  const provider = providerSchema.parse(c.req.param("provider"));
  const s = await getSession(c);
  if (!s || !(await readIntent(c))) return c.redirect("/mypage");
  if (!(await reauthMethods(c, s))[provider]) return c.redirect("/reauth");
  const res = await c.get("auth").api.signInSocial({
    // requestSignUp を付けないので、登録されていないアカウントでは会員を作らずエラーになる
    body: {
      provider,
      callbackURL: "/reauth/done",
      errorCallbackURL: "/reauth",
      // LINE の自動ログインを止め、ボタンを押すだけでは通らないようにする
      additionalParams: provider === "line" ? { disable_auto_login: "true" } : undefined,
    },
    headers: c.req.raw.headers,
    asResponse: true,
  });
  const url = await redirectUrl(res);
  if (!url) return c.redirect("/reauth?error=unknown");
  return redirectWithCookies(c, url, res.headers);
});

const reauthCodePage = async (c: C, email: string, error?: string | null, notice?: string | null) =>
  render(
    c,
    "本人確認",
    v.codeBody({
      heading: "本人確認コードの入力",
      destination: maskEmail(email),
      action: "/reauth/email/verify",
      resendAction: "/reauth/email",
      resendWait: await emailWait(c, email),
      backHref: "/reauth",
      error,
      notice,
    }),
    { status: error ? 400 : 200, resend: true },
  );

app.post("/reauth/email", async (c) => {
  const s = await getSession(c);
  if (!s || !(await readIntent(c))) return c.redirect("/mypage");
  const email = (await reauthMethods(c, s)).email;
  if (!email) return c.redirect("/reauth");
  const r = await sendLoginCode(c, email);
  return reauthCodePage(c, email, sendError(r), r.kind === "sent" ? "コードを送りました。" : resendNotice(r));
});

app.post("/reauth/email/verify", async (c) => {
  const s = await getSession(c);
  if (!s || !(await readIntent(c))) return c.redirect("/mypage");
  const email = (await reauthMethods(c, s)).email;
  if (!email) return c.redirect("/reauth");
  const { otp } = await readForm(c, otpForm);
  if (!/^\d{6}$/.test(otp)) return reauthCodePage(c, email, "6桁の数字を入力してください。");
  const res = await c
    .get("auth")
    .api.signInEmailOTP({ body: { email, otp }, headers: authHeaders(c), asResponse: true });
  if (!res.ok) return reauthCodePage(c, email, otpError((await apiError(res)).code));
  return redirectWithCookies(c, "/reauth/done", res.headers);
});

const reauthPhoneCode = async (c: C, phone: string, error?: string | null, notice?: string | null) =>
  render(
    c,
    "本人確認",
    v.codeBody({
      heading: "本人確認コードの入力",
      destination: maskPhone(phone),
      channel: "sms",
      action: "/reauth/phone/verify",
      resendAction: "/reauth/phone",
      resendWait: await phoneWait(c, phone),
      backHref: "/reauth",
      error,
      notice,
    }),
    { status: error ? 400 : 200, resend: true },
  );

app.post("/reauth/phone", async (c) => {
  const s = await getSession(c);
  if (!s || !(await readIntent(c))) return c.redirect("/mypage");
  const phone = phoneOf(s.user);
  if (!phone || !(await reauthMethods(c, s)).phone) return c.redirect("/reauth");
  const r = await sendSmsCode(c, phone);
  return reauthPhoneCode(c, phone, sendError(r), r.kind === "sent" ? "コードを送りました。" : resendNotice(r));
});

app.post("/reauth/phone/verify", async (c) => {
  const s = await getSession(c);
  if (!s || !(await readIntent(c))) return c.redirect("/mypage");
  const phone = phoneOf(s.user);
  if (!phone || !(await reauthMethods(c, s)).phone) return c.redirect("/reauth");
  const { otp } = await readForm(c, otpForm);
  if (!/^\d{6}$/.test(otp)) return reauthPhoneCode(c, phone, "6桁の数字を入力してください。");
  // 端末はログイン中のものなので、SMS のコードだけで本人確認する（新しいセッションができる）
  const res = await c
    .get("auth")
    .api.verifyPhoneNumber({ body: { phoneNumber: phone, code: otp }, headers: authHeaders(c), asResponse: true });
  if (!res.ok) return reauthPhoneCode(c, phone, smsOtpError((await apiError(res)).code));
  return redirectWithCookies(c, "/reauth/done", res.headers);
});

app.get("/reauth/done", async (c) => {
  const intent = await readIntent(c);
  const s = await getSession(c);
  if (!s) return c.redirect("/");
  if (!intent) return c.redirect("/mypage");
  if (s.user.id !== intent.uid) {
    clearIntent(c);
    return render(
      c,
      "操作を中止しました",
      v.messageBody({
        heading: "操作を中止しました",
        text: "別の会員情報でログインしたため、操作を中止しました。",
        href: "/mypage",
        link: "マイページへ",
      }),
    );
  }
  if (!isFresh(s.session.createdAt)) return c.redirect("/reauth?error=stale");
  // 本人確認の前のセッションを消し、端末一覧に同じ端末が2つ並ばないようにする
  if (intent.sid !== s.session.id) {
    await c.env.DB.prepare('DELETE FROM "session" WHERE "id" = ? AND "userId" = ?').bind(intent.sid, s.user.id).run();
  }
  clearIntent(c);
  return c.redirect(intent.ret);
});

// ---------- ログイン方法の追加・解除 ----------

const PROVIDER_NAME = { line: "LINE", google: "Google" } as const;

app.get("/link/:provider{line|google}", async (c) => {
  const provider = providerSchema.parse(c.req.param("provider"));
  if (!c.env.config.providers[provider]) return c.redirect("/mypage");
  const s = await requireFresh(c, `/link/${provider}`, `${PROVIDER_NAME[provider]}の登録`);
  if (s instanceof Response) return s;
  return render(
    c,
    `${PROVIDER_NAME[provider]}を登録する`,
    v.confirmBody({
      heading: `${PROVIDER_NAME[provider]}を登録する`,
      lines: [
        `${PROVIDER_NAME[provider]}の画面に移動します。登録すると、次回から${PROVIDER_NAME[provider]}でもログインできます。`,
      ],
      action: `/link/${provider}`,
      button: `${PROVIDER_NAME[provider]}の画面へ進む`,
    }),
  );
});

app.post("/link/:provider{line|google}", async (c) => {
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

app.get("/unlink/:provider{line|google}", async (c) => {
  const provider = providerSchema.parse(c.req.param("provider"));
  const s = await requireFresh(c, `/unlink/${provider}`, `${PROVIDER_NAME[provider]}の解除`);
  if (s instanceof Response) return s;
  return render(
    c,
    `${PROVIDER_NAME[provider]}を解除する`,
    v.confirmBody({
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

app.post("/unlink/:provider{line|google}", async (c) => {
  const provider = providerSchema.parse(c.req.param("provider"));
  const s = await requireFresh(c, `/unlink/${provider}`, `${PROVIDER_NAME[provider]}の解除`);
  if (s instanceof Response) return s;
  const accounts = await loadAccounts(c);
  const target = accounts.find((a) => a.providerId === provider);
  if (!target || !canRemove(c.env.config, s.user, accounts, provider)) return c.redirect("/mypage");
  await c.get("auth").api.unlinkAccount({ body: { accountId: target.id }, headers: c.req.raw.headers });
  return c.redirect("/mypage?done=unlinked");
});

// ---------- パスキー ----------

app.get("/passkeys/add", async (c) => {
  const s = await requireFresh(c, "/passkeys/add", "顔・指紋でのログインの登録");
  if (s instanceof Response) return s;
  return render(c, "顔・指紋でログインできるようにする", v.passkeyAddBody(deviceLabel(c.req.header("user-agent"))), {
    passkey: true,
  });
});

app.get("/passkeys/:id{[A-Za-z0-9_-]+}/delete", async (c) => {
  const id = c.req.param("id");
  const s = await requireFresh(c, `/passkeys/${id}/delete`, "パスキーの削除");
  if (s instanceof Response) return s;
  const pk = await c.env.DB.prepare('SELECT "name" FROM "passkey" WHERE "id" = ? AND "userId" = ?')
    .bind(id, s.user.id)
    .first<{ name: string | null }>();
  if (!pk) return c.redirect("/mypage");
  return render(
    c,
    "パスキーを削除する",
    v.confirmBody({
      heading: "パスキーを削除する",
      lines: [
        `「${pk.name || "パスキー"}」を削除します。端末側に残ったパスキーも、スマホやパソコンの設定から削除してください。`,
      ],
      action: `/passkeys/${id}/delete`,
      button: "削除する",
      danger: true,
    }),
  );
});

app.post("/passkeys/:id{[A-Za-z0-9_-]+}/delete", async (c) => {
  const id = c.req.param("id");
  const s = await requireFresh(c, `/passkeys/${id}/delete`, "パスキーの削除");
  if (s instanceof Response) return s;
  await c.get("auth").api.deletePasskey({ body: { id }, headers: c.req.raw.headers });
  return c.redirect("/mypage?done=passkey-deleted");
});

// ---------- メールアドレスの登録・変更 ----------

const CHANGE_COOKIE = "change_email";

const emailChangeEntry = (c: C, error?: string | null, email?: string) =>
  render(
    c,
    "メールアドレスの登録・変更",
    v.emailEntryBody({ heading: "メールアドレスの登録・変更", action: "/email/change", error, email }),
    { status: error ? 400 : 200 },
  );

const emailChangeCode = async (c: C, email: string, error?: string | null, notice?: string | null) =>
  render(
    c,
    "確認コードの入力",
    v.codeBody({
      heading: "確認コードの入力",
      destination: maskEmail(email),
      action: "/email/change/verify",
      resendAction: "/email/change/resend",
      resendWait: await emailWait(c, email),
      backHref: "/email/change",
      error,
      notice,
    }),
    { status: error ? 400 : 200, resend: true },
  );

async function sendChangeCode(c: C, newEmail: string): Promise<SendResult> {
  const limited = await otpThrottle(c, newEmail);
  if (limited.kind !== "sent") return limited;
  try {
    // ほかの会員が使っているアドレスでも同じ応答（コードは送られない）
    await c.get("auth").api.requestEmailChangeEmailOTP({ body: { newEmail }, headers: c.req.raw.headers });
  } catch (e) {
    console.error("確認コードの送信に失敗しました", e);
    return { kind: "error", error: "コードを送れませんでした。メールアドレスを確かめて、もう一度お試しください。" };
  }
  return SENT;
}

app.get("/email/change", async (c) => {
  if (!mailEnabled(c.env.config)) return c.redirect("/mypage");
  const s = await requireFresh(c, "/email/change", "メールアドレスの登録・変更");
  if (s instanceof Response) return s;
  return emailChangeEntry(c);
});

app.post("/email/change", async (c) => {
  if (!mailEnabled(c.env.config)) return c.redirect("/mypage");
  const s = await requireFresh(c, "/email/change", "メールアドレスの登録・変更");
  if (s instanceof Response) return s;
  const { email: newEmail } = await readForm(c, emailForm);
  if (!isEmail(newEmail)) return emailChangeEntry(c, "メールアドレスの形式を確かめてください。", newEmail);
  if (newEmail === s.user.email.toLowerCase()) return emailChangeEntry(c, "今と同じメールアドレスです。", newEmail);
  const error = sendError(await sendChangeCode(c, newEmail));
  if (error) return emailChangeEntry(c, error, newEmail);
  await setSignedCookie(c, CHANGE_COOKIE, newEmail, c.env.secrets.authSecret, otpCookieOpts(c));
  return c.redirect("/email/change/code");
});

async function changeEmailFromCookie(c: C): Promise<string | null> {
  const value = await getSignedCookie(c, c.env.secrets.authSecret, CHANGE_COOKIE);
  return typeof value === "string" && isEmail(value) ? value : null;
}

app.get("/email/change/code", async (c) => {
  const s = await requireFresh(c, "/email/change", "メールアドレスの登録・変更");
  if (s instanceof Response) return s;
  const email = await changeEmailFromCookie(c);
  if (!email) return c.redirect("/email/change");
  return emailChangeCode(c, email);
});

app.post("/email/change/resend", async (c) => {
  const s = await requireFresh(c, "/email/change", "メールアドレスの登録・変更");
  if (s instanceof Response) return s;
  const email = await changeEmailFromCookie(c);
  if (!email) return c.redirect("/email/change");
  const r = await sendChangeCode(c, email);
  return emailChangeCode(c, email, sendError(r), resendNotice(r));
});

app.post("/email/change/verify", async (c) => {
  const s = await requireFresh(c, "/email/change", "メールアドレスの登録・変更");
  if (s instanceof Response) return s;
  const newEmail = await changeEmailFromCookie(c);
  if (!newEmail) return c.redirect("/email/change");
  const { otp } = await readForm(c, otpForm);
  if (!/^\d{6}$/.test(otp)) return emailChangeCode(c, newEmail, "6桁の数字を入力してください。");
  const res = await c
    .get("auth")
    .api.changeEmailEmailOTP({ body: { newEmail, otp }, headers: c.req.raw.headers, asResponse: true });
  if (!res.ok) {
    const err = await apiError(res);
    const message =
      err.message === "Email already in use"
        ? "このメールアドレスは、すでに別の会員情報で使われています。"
        : otpError(err.code);
    return emailChangeCode(c, newEmail, message);
  }
  deleteCookie(c, CHANGE_COOKIE, { path: "/", secure: c.env.config.secure });
  return redirectWithCookies(c, "/mypage?done=email", res.headers);
});

// ---------- 電話番号の登録・変更 ----------

const CHANGE_PHONE_COOKIE = "change_phone";

const phoneChangeEntry = (c: C, error?: string | null, phone?: string) =>
  render(
    c,
    "電話番号の登録・変更",
    v.phoneEntryBody({
      heading: "電話番号の登録・変更",
      lead: "SMS を受け取れる携帯電話番号を入力してください。入力した番号に6桁の確認コードを送ります。スマホを買い替えたときなどのログインや、ご連絡に使います。",
      action: "/phone/change",
      backHref: "/mypage",
      error,
      phone,
    }),
    { status: error ? 400 : 200 },
  );

const phoneChangeCode = async (c: C, phone: string, error?: string | null, notice?: string | null) =>
  render(
    c,
    "確認コードの入力",
    v.codeBody({
      heading: "確認コードの入力",
      destination: maskPhone(phone),
      channel: "sms",
      action: "/phone/change/verify",
      resendAction: "/phone/change/resend",
      resendWait: await phoneWait(c, phone),
      backHref: "/phone/change",
      error,
      notice,
    }),
    { status: error ? 400 : 200, resend: true },
  );

/** メールを後ろで送る（失敗しても画面の操作は続ける） */
function mailInBackground(c: C, mail: Mail, what: string) {
  c.executionCtx.waitUntil(
    sendMail(c.env.config, c.env.secrets, mail).catch((e) => console.error(`${what}の送信に失敗しました`, e)),
  );
}

/**
 * SMS で確認できた電話番号を会員に登録する。SMS を受け取れた人を今の持ち主とみなし、
 * ほかの会員に登録されていれば外して付け替える（解約後に割り当て直された番号のため）。
 * 本人と、番号を外された会員にメールで知らせる。
 */
async function applyPhone(c: C, user: Session["user"], phone: string) {
  const previous = await c.env.DB.prepare(
    'SELECT "id", "email", "emailVerified" FROM "user" WHERE "phoneNumber" = ? AND "id" != ?',
  )
    .bind(phone, user.id)
    .first<PhoneOwner>();
  const now = new Date();
  await c.env.DB.batch([
    c.env.DB.prepare(
      'UPDATE "user" SET "phoneNumber" = NULL, "phoneNumberVerified" = 0, "updatedAt" = ? WHERE "phoneNumber" = ? AND "id" != ?',
    ).bind(now.toISOString(), phone, user.id),
    c.env.DB.prepare(
      'UPDATE "user" SET "phoneNumber" = ?, "phoneNumberVerified" = 1, "updatedAt" = ? WHERE "id" = ?',
    ).bind(phone, now.toISOString(), user.id),
  ]);
  if (canUseEmailLogin(c.env.config, user)) {
    mailInBackground(
      c,
      phoneChangedMail(c.env.config, user.email, formatJst(now), maskPhone(phone), !phoneOf(user)),
      "電話番号の変更通知",
    );
  }
  if (previous && mailEnabled(c.env.config) && previous.emailVerified && !isPlaceholderEmail(previous.email)) {
    mailInBackground(
      c,
      phoneReleasedMail(c.env.config, previous.email, formatJst(now), maskPhone(phone)),
      "電話番号の解除通知",
    );
  }
}

app.get("/phone/change", async (c) => {
  if (!smsEnabled(c.env.config)) return c.redirect("/mypage");
  const s = await requireFresh(c, "/phone/change", "電話番号の登録・変更");
  if (s instanceof Response) return s;
  return phoneChangeEntry(c);
});

app.post("/phone/change", async (c) => {
  if (!smsEnabled(c.env.config)) return c.redirect("/mypage");
  const s = await requireFresh(c, "/phone/change", "電話番号の登録・変更");
  if (s instanceof Response) return s;
  const { phone: input } = await readForm(c, phoneForm);
  const phone = normalizePhone(input);
  if (!phone) return phoneChangeEntry(c, PHONE_INVALID, input);
  if (phoneOf(s.user) === phone) return phoneChangeEntry(c, "今と同じ電話番号です。", input);
  // ほかの会員が登録している番号にも送る（解約後に割り当て直された番号を、今の持ち主が登録できるように）
  const error = sendError(await sendSmsCode(c, phone));
  if (error) return phoneChangeEntry(c, error, input);
  await setSignedCookie(c, CHANGE_PHONE_COOKIE, phone, c.env.secrets.authSecret, otpCookieOpts(c));
  return c.redirect("/phone/change/code");
});

app.get("/phone/change/code", async (c) => {
  const s = await requireFresh(c, "/phone/change", "電話番号の登録・変更");
  if (s instanceof Response) return s;
  const phone = await cookiePhone(c, CHANGE_PHONE_COOKIE);
  if (!phone) return c.redirect("/phone/change");
  return phoneChangeCode(c, phone);
});

app.post("/phone/change/resend", async (c) => {
  const s = await requireFresh(c, "/phone/change", "電話番号の登録・変更");
  if (s instanceof Response) return s;
  const phone = await cookiePhone(c, CHANGE_PHONE_COOKIE);
  if (!phone) return c.redirect("/phone/change");
  const r = await sendSmsCode(c, phone);
  return phoneChangeCode(c, phone, sendError(r), resendNotice(r));
});

app.post("/phone/change/verify", async (c) => {
  const s = await requireFresh(c, "/phone/change", "電話番号の登録・変更");
  if (s instanceof Response) return s;
  const phone = await cookiePhone(c, CHANGE_PHONE_COOKIE);
  if (!phone) return c.redirect("/phone/change");
  const { otp } = await readForm(c, otpForm);
  if (!/^\d{6}$/.test(otp)) return phoneChangeCode(c, phone, "6桁の数字を入力してください。");
  // コードだけを確かめる（会員の更新は下で行う。Better Auth の更新は、ほかの会員が使っている番号を拒否するため）
  const res = await c
    .get("auth")
    .api.consumePhoneNumberOTP({ body: { phoneNumber: phone, code: otp }, asResponse: true });
  if (!res.ok) return phoneChangeCode(c, phone, smsOtpError((await apiError(res)).code));

  await applyPhone(c, s.user, phone);
  deleteCookie(c, CHANGE_PHONE_COOKIE, { path: "/", secure: c.env.config.secure });
  return c.redirect("/mypage?done=phone");
});

// ---------- 退会 ----------

app.get("/account/delete", async (c) => {
  const s = await requireFresh(c, "/account/delete", "退会");
  if (s instanceof Response) return s;
  return render(
    c,
    "退会する",
    v.confirmBody({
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

app.post("/account/delete", async (c) => {
  const s = await requireFresh(c, "/account/delete", "退会");
  if (s instanceof Response) return s;
  const res = await c.get("auth").api.deleteUser({ body: {}, headers: c.req.raw.headers, asResponse: true });
  if (!res.ok) {
    console.error("退会に失敗しました", res.status, await res.text());
    return c.redirect("/mypage?error=delete_failed");
  }
  deleteCookie(c, deviceCookieName(c.env.config), { path: "/", secure: c.env.config.secure });
  return redirectWithCookies(c, "/?done=deleted", res.headers);
});

app.notFound((c) =>
  render(
    c,
    "ページが見つかりません",
    v.messageBody({ heading: "ページが見つかりません", text: "URLを確かめてください。", href: "/", link: "トップへ" }),
    { status: 404 },
  ),
);

app.onError((err, c) => {
  // 他サイトからのフォーム送信（csrf）などは、その状態コードのまま返す
  if (err instanceof HTTPException) {
    return c.html(
      v.layout({
        title: "受け付けられませんでした",
        app: c.env.config.appName,
        body: v.messageBody({
          heading: "受け付けられませんでした",
          text: "このページを開き直してから、もう一度お試しください。",
          href: "/",
          link: "トップへ",
        }),
      }),
      err.status,
    );
  }
  console.error(err);
  return c.html(
    v.layout({
      title: "エラー",
      app: c.env.config.appName,
      body: v.messageBody({
        heading: "エラーが発生しました",
        text: "時間をおいて、もう一度お試しください。",
        href: "/",
        link: "トップへ",
      }),
    }),
    500,
  );
});

/** 1日1回の掃除（wrangler.jsonc の triggers.crons）。期限切れの記録を消す */
async function cleanup(env: Env) {
  const now = Date.now();
  const iso = (ms: number) => new Date(ms).toISOString();
  const results = await env.DB.batch([
    env.DB.prepare('DELETE FROM "session" WHERE "expiresAt" < ?').bind(iso(now)),
    env.DB.prepare('DELETE FROM "verification" WHERE "expiresAt" < ?').bind(iso(now)),
    env.DB.prepare('DELETE FROM "throttle" WHERE "lastAt" < ?').bind(now - 2 * 864e5),
    env.DB.prepare('DELETE FROM "rateLimit" WHERE "lastRequest" < ?').bind(now - 864e5),
    // 端末の Cookie の有効期限（400日）を過ぎた記録
    env.DB.prepare('DELETE FROM "knownDevice" WHERE "lastSeenAt" < ?').bind(iso(now - 400 * 864e5)),
  ]);
  console.log(
    "cleanup",
    results.map((r) => r.meta.changes),
  );
}

export default {
  // 環境変数はここで 1 回だけ検査し、アプリには検査済みの設定と秘密だけを渡す（src/config.ts）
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
  scheduled: (_controller, env, ctx) => ctx.waitUntil(cleanup(env)),
} satisfies ExportedHandler<Env>;

import { Hono, type Context } from "hono";
import { csrf } from "hono/csrf";
import { HTTPException } from "hono/http-exception";
import { deleteCookie, getSignedCookie, setSignedCookie } from "hono/cookie";
import type { Env } from "./env";
import { envForRequest } from "./dev-origin";
import {
  createAuth,
  deviceCookieName,
  isFresh,
  isSecure,
  providersEnabled,
  FRESH_AGE_SEC,
  type Auth,
} from "./auth";
import { isPlaceholderEmail, mailEnabled } from "./mail";
import { check, record, sha256, type Limit } from "./throttle";
import { deviceLabel, formatJst, regionLabel } from "./ua";
import * as v from "./views";
import passkeyScript from "./client/passkey.client.js";

type Vars = { auth: Auth; csp: string };
type C = Context<{ Bindings: Env; Variables: Vars }>;
type Session = NonNullable<Awaited<ReturnType<Auth["api"]["getSession"]>>>;

const app = new Hono<{ Bindings: Env; Variables: Vars }>();

// ---------- 共通 ----------

const FORM_ACTION = "'self' https://access.line.me https://accounts.google.com";
const CSP_BASE = `default-src 'none'; style-src 'self'; img-src 'self' data:; form-action ${FORM_ACTION}; frame-ancestors 'none'; base-uri 'none'`;
const CSP_PASSKEY = `${CSP_BASE}; script-src 'self'; connect-src 'self'`;
const CSP_TURNSTILE = `${CSP_BASE}; script-src https://challenges.cloudflare.com; frame-src https://challenges.cloudflare.com; connect-src https://challenges.cloudflare.com`;

app.use("*", async (c, next) => {
  c.set("auth", createAuth(c.env, c.executionCtx));
  c.set("csp", CSP_BASE);
  await next();
  // c.header は、ヘッダーを変更できない Response でも作り直して設定する
  c.header("Content-Security-Policy", c.get("csp"));
  c.header("X-Content-Type-Options", "nosniff");
  c.header("X-Frame-Options", "DENY");
  c.header("Referrer-Policy", "strict-origin-when-cross-origin");
  c.header("Cross-Origin-Opener-Policy", "same-origin");
  c.header("Permissions-Policy", "camera=(), microphone=(), geolocation=(), payment=()");
  if (isSecure(c.env)) c.header("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  if ((c.res.headers.get("content-type") ?? "").startsWith("text/html")) c.header("Cache-Control", "no-store");
});

// 他サイトからのフォーム送信を拒否（403）
app.use("*", csrf({ origin: (origin, c) => origin === new URL((c.env as Env).BASE_URL).origin }));

function render(c: C, title: string, body: v.Page["body"], opts: { passkey?: boolean; turnstile?: boolean; status?: 200 | 400 | 403 | 404 | 429 } = {}) {
  if (opts.passkey) c.set("csp", CSP_PASSKEY);
  if (opts.turnstile) c.set("csp", CSP_TURNSTILE);
  return c.html(
    v.layout({ title, app: c.env.APP_NAME, body, passkeyScript: opts.passkey, turnstile: opts.turnstile }),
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

async function getSession(c: C): Promise<Session | null> {
  return c.get("auth").api.getSession({ headers: c.req.raw.headers });
}

async function apiError(res: Response): Promise<{ code?: string; message?: string }> {
  return ((await res.clone().json().catch(() => null)) as { code?: string; message?: string } | null) ?? {};
}

const LOGIN_ERRORS: Record<string, string> = {
  access_denied: "ログインがキャンセルされました。もう一度お試しください。",
  account_not_linked: "同じメールアドレスの会員情報がすでにあります。前回と同じ方法でログインしてください。",
  "account not linked": "同じメールアドレスの会員情報がすでにあります。前回と同じ方法でログインしてください。",
  account_already_linked_to_different_user: "このアカウントは、すでに別の会員情報で使われています。",
  unable_to_link_account: "ログイン方法を追加できませんでした。もう一度お試しください。",
  session_expired: "ログインの有効期限が切れました。もう一度ログインしてください。",
};
const loginError = (code?: string | null) => (code ? LOGIN_ERRORS[code] ?? "ログインできませんでした。もう一度お試しください。" : null);

const maskEmail = (email: string) => {
  const [local, domain] = email.split("@");
  return `${local.slice(0, 2)}${"*".repeat(Math.max(1, local.length - 2))}@${domain}`;
};

/** 設定された URL のうち https:// と http:// だけを使う */
const safeUrl = (s?: string) => (s && /^https?:\/\//.test(s) ? s : undefined);

const isEmail = (s: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s) && s.length <= 254;

// ---------- 配信ファイル ----------

app.get("/assets/app.css", (c) =>
  c.body(v.CSS, 200, { "content-type": "text/css; charset=utf-8", "cache-control": "public, max-age=3600" }),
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
    email: isPlaceholderEmail(s.user.email) ? null : s.user.email,
    emailVerified: Boolean(s.user.emailVerified),
    createdAt: s.user.createdAt,
  });
});

// ---------- ログイン ----------

app.get("/", async (c) => {
  if (await getSession(c)) return c.redirect("/mypage");
  const enabled = providersEnabled(c.env);
  return render(
    c,
    "ログイン・会員登録",
    v.loginBody({
      ...enabled,
      email: mailEnabled(c.env),
      error: loginError(c.req.query("error")),
      notice: c.req.query("done") === "deleted" ? "退会しました。ご利用ありがとうございました。" : null,
      termsUrl: safeUrl(c.env.TERMS_URL),
      privacyUrl: safeUrl(c.env.PRIVACY_URL),
    }),
    { passkey: true },
  );
});

app.post("/login/:provider{line|google}", async (c) => {
  const provider = c.req.param("provider") as "line" | "google";
  if (!providersEnabled(c.env)[provider]) return c.redirect("/");
  const res = await c.get("auth").api.signInSocial({
    body: { provider, callbackURL: "/mypage", errorCallbackURL: "/", requestSignUp: true },
    headers: c.req.raw.headers,
    asResponse: true,
  });
  const data = (await res.clone().json().catch(() => null)) as { url?: string } | null;
  if (!res.ok || !data?.url) return c.redirect("/?error=unknown");
  return redirectWithCookies(c, data.url, res.headers);
});

app.post("/logout", async (c) => {
  const res = await c.get("auth").api.signOut({ headers: c.req.raw.headers, asResponse: true });
  return redirectWithCookies(c, "/", res.headers);
});

// ---------- メールアドレスでのログイン ----------

const OTP_EMAIL_LIMIT: Limit = { windowSec: 3600, max: 5, minGapSec: 60 };
const OTP_IP_LIMIT: Limit = { windowSec: 3600, max: 30 };
const OTP_COOKIE = "otp_email";

async function verifyTurnstile(c: C, token: string | undefined): Promise<boolean> {
  if (!c.env.TURNSTILE_SECRET_KEY || !c.env.TURNSTILE_SITE_KEY) return true;
  if (!token) return false;
  const body = new FormData();
  body.set("secret", c.env.TURNSTILE_SECRET_KEY);
  body.set("response", token);
  const ip = c.req.header("cf-connecting-ip");
  if (ip) body.set("remoteip", ip);
  const res = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", { method: "POST", body });
  const data = (await res.json().catch(() => null)) as { success?: boolean } | null;
  return Boolean(data?.success);
}

/** コード送信の回数制限。メールアドレスごと・IPアドレスごと */
async function otpThrottle(c: C, email: string): Promise<string | null> {
  const emailKey = `otp:email:${await sha256(email)}`;
  const ipKey = `otp:ip:${c.req.header("cf-connecting-ip") ?? "unknown"}`;
  const byEmail = await check(c.env.DB, emailKey, OTP_EMAIL_LIMIT);
  const byIp = await check(c.env.DB, ipKey, OTP_IP_LIMIT);
  const blocked = !byEmail.ok ? byEmail : !byIp.ok ? byIp : null;
  if (blocked && !blocked.ok) {
    return blocked.reason === "gap"
      ? `コードの再送は、${blocked.retryAfterSec}秒たってからお試しください。`
      : "送信回数の上限に達しました。1時間ほどたってからお試しください。";
  }
  await record(c.env.DB, emailKey, OTP_EMAIL_LIMIT);
  await record(c.env.DB, ipKey, OTP_IP_LIMIT);
  return null;
}

async function sendLoginCode(c: C, email: string): Promise<string | null> {
  const limited = await otpThrottle(c, email);
  if (limited) return limited;
  try {
    // 登録の有無にかかわらず同じ応答になる（未登録なら初回ログインで会員を作る）
    await c.get("auth").api.sendVerificationOTP({ body: { email, type: "sign-in" }, headers: c.req.raw.headers });
  } catch (e) {
    console.error("コード送信に失敗しました", e);
    return "コードを送れませんでした。メールアドレスを確かめて、もう一度お試しください。";
  }
  return null;
}

const otpCookieOpts = (c: C) =>
  ({ httpOnly: true, secure: isSecure(c.env), sameSite: "Lax", path: "/", maxAge: 600 }) as const;

app.get("/login/email", async (c) => {
  if (!mailEnabled(c.env)) return c.redirect("/");
  if (await getSession(c)) return c.redirect("/mypage");
  const turnstile = Boolean(c.env.TURNSTILE_SITE_KEY && c.env.TURNSTILE_SECRET_KEY);
  return render(c, "メールアドレスでログイン", v.emailEntryBody({ turnstileSiteKey: turnstile ? c.env.TURNSTILE_SITE_KEY : undefined }), { turnstile });
});

app.post("/login/email", async (c) => {
  if (!mailEnabled(c.env)) return c.redirect("/");
  const form = await c.req.parseBody();
  const email = String(form.email ?? "").trim().toLowerCase();
  const turnstile = Boolean(c.env.TURNSTILE_SITE_KEY && c.env.TURNSTILE_SECRET_KEY);
  const again = (error: string) =>
    render(c, "メールアドレスでログイン", v.emailEntryBody({ error, email, turnstileSiteKey: turnstile ? c.env.TURNSTILE_SITE_KEY : undefined }), { turnstile, status: 400 });
  if (!isEmail(email)) return again("メールアドレスの形式を確かめてください。");
  if (!(await verifyTurnstile(c, form["cf-turnstile-response"] as string | undefined))) {
    return again("確認が完了しませんでした。もう一度お試しください。");
  }
  const error = await sendLoginCode(c, email);
  if (error) return again(error);
  await setSignedCookie(c, OTP_COOKIE, email, c.env.BETTER_AUTH_SECRET, otpCookieOpts(c));
  return c.redirect("/login/email/code");
});

async function otpEmail(c: C): Promise<string | null> {
  const value = await getSignedCookie(c, c.env.BETTER_AUTH_SECRET, OTP_COOKIE);
  return typeof value === "string" && isEmail(value) ? value : null;
}

const loginCodePage = (c: C, email: string, error?: string | null, notice?: string | null) =>
  render(
    c,
    "ログインコードの入力",
    v.codeBody({
      heading: "ログインコードの入力",
      maskedEmail: maskEmail(email),
      action: "/login/email/verify",
      resendAction: "/login/email/resend",
      backHref: "/login/email",
      error,
      notice,
    }),
    { status: error ? 400 : 200 },
  );

app.get("/login/email/code", async (c) => {
  const email = await otpEmail(c);
  if (!email) return c.redirect("/login/email");
  return loginCodePage(c, email);
});

app.post("/login/email/resend", async (c) => {
  const email = await otpEmail(c);
  if (!email) return c.redirect("/login/email");
  const error = await sendLoginCode(c, email);
  return loginCodePage(c, email, error, error ? null : "コードを再送しました。");
});

const OTP_ERRORS: Record<string, string> = {
  INVALID_OTP: "コードが違います。もう一度入力してください。",
  TOO_MANY_ATTEMPTS: "3回間違えたため、このコードは使えなくなりました。コードを再送してください。",
  OTP_EXPIRED: "コードの有効期限（5分）が切れました。コードを再送してください。",
};
const otpError = (code?: string) => (code && OTP_ERRORS[code]) || "確認できませんでした。コードを再送してください。";

app.post("/login/email/verify", async (c) => {
  const email = await otpEmail(c);
  if (!email) return c.redirect("/login/email");
  const otp = String((await c.req.parseBody()).otp ?? "").trim();
  if (!/^\d{6}$/.test(otp)) return loginCodePage(c, email, "6桁の数字を入力してください。");
  const res = await c.get("auth").api.signInEmailOTP({ body: { email, otp }, headers: authHeaders(c), asResponse: true });
  if (!res.ok) return loginCodePage(c, email, otpError((await apiError(res)).code));
  deleteCookie(c, OTP_COOKIE, { path: "/", secure: isSecure(c.env) });
  return redirectWithCookies(c, "/mypage", res.headers);
});

// ---------- マイページ ----------

type AccountRow = { id: string; providerId: string; accountId: string };

async function loadAccounts(c: C): Promise<AccountRow[]> {
  return (await c.get("auth").api.listUserAccounts({ headers: c.req.raw.headers })) as AccountRow[];
}

/** メールのコードでログインできる状態か（送信が設定済みで、確認済みの実アドレスがある） */
const canUseEmailLogin = (env: Env, user: Session["user"]) =>
  mailEnabled(env) && Boolean(user.emailVerified) && !isPlaceholderEmail(user.email);

/** その会員がほかのログイン方法を残せるか（最後のログイン方法は外せない） */
function canRemove(env: Env, user: Session["user"], accounts: AccountRow[], providerId: string) {
  const enabled = providersEnabled(env) as Record<string, boolean>;
  const others = accounts.filter((a) => a.providerId !== providerId && enabled[a.providerId]).length;
  return others + (canUseEmailLogin(env, user) ? 1 : 0) >= 1;
}

const NOTICES: Record<string, string> = {
  linked: "ログイン方法を追加しました。",
  unlinked: "ログイン方法を解除しました。",
  passkey: "顔・指紋でログインできるようにしました。",
  "passkey-deleted": "パスキーを削除しました。",
  email: "メールアドレスを登録しました。",
  revoked: "ほかの端末をログアウトしました。",
};

app.get("/mypage", async (c) => {
  const s = await getSession(c);
  if (!s) return c.redirect("/");
  const { user, session } = s;
  const enabled = providersEnabled(c.env);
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
  const deviceId = c.req.header("cookie")?.match(new RegExp(`(?:^|;\\s*)${deviceCookieName(c.env)}=([^;]+)`))?.[1];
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
            action: canRemove(c.env, user, accounts, id) ? { href: `/unlink/${id}`, label: "解除", danger: true } : undefined,
          }
        : { name, status: "未登録", action: enabled[id] ? { href: `/link/${id}`, label: "登録する" } : undefined },
    );
  }
  if (mailEnabled(c.env)) {
    methods.push(
      canUseEmailLogin(c.env, user)
        ? { name: "メールアドレス", status: "登録済み", action: { href: "/email/change", label: "変更" } }
        : { name: "メールアドレス", status: "未登録", action: { href: "/email/change", label: "登録する" } },
    );
  }

  return render(
    c,
    "マイページ",
    v.mypageBody({
      name: user.name,
      email: isPlaceholderEmail(user.email) ? null : user.email,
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
type Intent = { ret: string; purpose: string; uid: string; sid: string; exp: number };

/** 戻り先として受け付けるパス（オープンリダイレクト防止） */
const RETURN_PATHS = [
  /^\/link\/(line|google)$/,
  /^\/unlink\/(line|google)$/,
  /^\/passkeys\/add$/,
  /^\/passkeys\/[A-Za-z0-9_-]+\/delete$/,
  /^\/email\/change$/,
  /^\/account\/delete$/,
];

async function readIntent(c: C): Promise<Intent | null> {
  const raw = await getSignedCookie(c, c.env.BETTER_AUTH_SECRET, INTENT_COOKIE);
  if (typeof raw !== "string") return null;
  try {
    const intent = JSON.parse(raw) as Intent;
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
  await setSignedCookie(c, INTENT_COOKIE, JSON.stringify(intent), c.env.BETTER_AUTH_SECRET, {
    httpOnly: true,
    secure: isSecure(c.env),
    sameSite: "Lax",
    path: "/",
    maxAge: FRESH_AGE_SEC,
  });
  return c.redirect("/reauth");
}

const clearIntent = (c: C) => deleteCookie(c, INTENT_COOKIE, { path: "/", secure: isSecure(c.env) });

async function reauthMethods(c: C, s: Session) {
  const enabled = providersEnabled(c.env);
  const accounts = await loadAccounts(c);
  const passkeys = await c.env.DB.prepare('SELECT COUNT(*) AS "n" FROM "passkey" WHERE "userId" = ?')
    .bind(s.user.id)
    .first<{ n: number }>();
  return {
    passkey: (passkeys?.n ?? 0) > 0,
    line: enabled.line && accounts.some((a) => a.providerId === "line"),
    google: enabled.google && accounts.some((a) => a.providerId === "google"),
    email: canUseEmailLogin(c.env, s.user) ? s.user.email : null,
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
      error: code ? REAUTH_ERRORS[code] ?? "本人確認ができませんでした。もう一度お試しください。" : null,
    }),
    { passkey: true },
  );
});

app.get("/reauth/cancel", (c) => {
  clearIntent(c);
  return c.redirect("/mypage");
});

app.post("/reauth/:provider{line|google}", async (c) => {
  const provider = c.req.param("provider") as "line" | "google";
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
  const data = (await res.clone().json().catch(() => null)) as { url?: string } | null;
  if (!res.ok || !data?.url) return c.redirect("/reauth?error=unknown");
  return redirectWithCookies(c, data.url, res.headers);
});

const reauthCodePage = (c: C, email: string, error?: string | null, notice?: string | null) =>
  render(
    c,
    "本人確認",
    v.codeBody({
      heading: "本人確認コードの入力",
      maskedEmail: maskEmail(email),
      action: "/reauth/email/verify",
      resendAction: "/reauth/email",
      backHref: "/reauth",
      error,
      notice,
    }),
    { status: error ? 400 : 200 },
  );

app.post("/reauth/email", async (c) => {
  const s = await getSession(c);
  if (!s || !(await readIntent(c))) return c.redirect("/mypage");
  const email = (await reauthMethods(c, s)).email;
  if (!email) return c.redirect("/reauth");
  const error = await sendLoginCode(c, email);
  return reauthCodePage(c, email, error, error ? null : "コードを送りました。");
});

app.post("/reauth/email/verify", async (c) => {
  const s = await getSession(c);
  if (!s || !(await readIntent(c))) return c.redirect("/mypage");
  const email = (await reauthMethods(c, s)).email;
  if (!email) return c.redirect("/reauth");
  const otp = String((await c.req.parseBody()).otp ?? "").trim();
  if (!/^\d{6}$/.test(otp)) return reauthCodePage(c, email, "6桁の数字を入力してください。");
  const res = await c.get("auth").api.signInEmailOTP({ body: { email, otp }, headers: authHeaders(c), asResponse: true });
  if (!res.ok) return reauthCodePage(c, email, otpError((await apiError(res)).code));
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
  const provider = c.req.param("provider") as "line" | "google";
  if (!providersEnabled(c.env)[provider]) return c.redirect("/mypage");
  const s = await requireFresh(c, `/link/${provider}`, `${PROVIDER_NAME[provider]}の登録`);
  if (s instanceof Response) return s;
  return render(
    c,
    `${PROVIDER_NAME[provider]}を登録する`,
    v.confirmBody({
      heading: `${PROVIDER_NAME[provider]}を登録する`,
      lines: [`${PROVIDER_NAME[provider]}の画面に移動します。登録すると、次回から${PROVIDER_NAME[provider]}でもログインできます。`],
      action: `/link/${provider}`,
      button: `${PROVIDER_NAME[provider]}の画面へ進む`,
    }),
  );
});

app.post("/link/:provider{line|google}", async (c) => {
  const provider = c.req.param("provider") as "line" | "google";
  if (!providersEnabled(c.env)[provider]) return c.redirect("/mypage");
  const s = await requireFresh(c, `/link/${provider}`, `${PROVIDER_NAME[provider]}の登録`);
  if (s instanceof Response) return s;
  const res = await c.get("auth").api.linkSocialAccount({
    body: { provider, callbackURL: "/mypage?done=linked", errorCallbackURL: "/mypage" },
    headers: c.req.raw.headers,
    asResponse: true,
  });
  const data = (await res.clone().json().catch(() => null)) as { url?: string } | null;
  if (!res.ok || !data?.url) return c.redirect("/mypage?error=unable_to_link_account");
  return redirectWithCookies(c, data.url, res.headers);
});

app.get("/unlink/:provider{line|google}", async (c) => {
  const provider = c.req.param("provider") as "line" | "google";
  const s = await requireFresh(c, `/unlink/${provider}`, `${PROVIDER_NAME[provider]}の解除`);
  if (s instanceof Response) return s;
  return render(
    c,
    `${PROVIDER_NAME[provider]}を解除する`,
    v.confirmBody({
      heading: `${PROVIDER_NAME[provider]}を解除する`,
      lines: [`解除すると、${PROVIDER_NAME[provider]}ではログインできなくなります。ほかの登録済みの方法でログインしてください。`],
      action: `/unlink/${provider}`,
      button: "解除する",
      danger: true,
    }),
  );
});

app.post("/unlink/:provider{line|google}", async (c) => {
  const provider = c.req.param("provider") as "line" | "google";
  const s = await requireFresh(c, `/unlink/${provider}`, `${PROVIDER_NAME[provider]}の解除`);
  if (s instanceof Response) return s;
  const accounts = await loadAccounts(c);
  const target = accounts.find((a) => a.providerId === provider);
  if (!target || !canRemove(c.env, s.user, accounts, provider)) return c.redirect("/mypage");
  await c.get("auth").api.unlinkAccount({ body: { accountId: target.id }, headers: c.req.raw.headers });
  return c.redirect("/mypage?done=unlinked");
});

// ---------- パスキー ----------

app.get("/passkeys/add", async (c) => {
  const s = await requireFresh(c, "/passkeys/add", "顔・指紋でのログインの登録");
  if (s instanceof Response) return s;
  return render(c, "顔・指紋でログインできるようにする", v.passkeyAddBody(deviceLabel(c.req.header("user-agent"))), { passkey: true });
});

app.get("/passkeys/:id{[A-Za-z0-9_-]+}/delete", async (c) => {
  const id = c.req.param("id");
  const s = await requireFresh(c, `/passkeys/${id}/delete`, "パスキーの削除");
  if (s instanceof Response) return s;
  const pk = await c.env.DB.prepare('SELECT "name" FROM "passkey" WHERE "id" = ? AND "userId" = ?').bind(id, s.user.id).first<{ name: string | null }>();
  if (!pk) return c.redirect("/mypage");
  return render(
    c,
    "パスキーを削除する",
    v.confirmBody({
      heading: "パスキーを削除する",
      lines: [`「${pk.name || "パスキー"}」を削除します。端末側に残ったパスキーも、スマホやパソコンの設定から削除してください。`],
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

const emailChangeCode = (c: C, email: string, error?: string | null, notice?: string | null) =>
  render(
    c,
    "確認コードの入力",
    v.codeBody({
      heading: "確認コードの入力",
      maskedEmail: maskEmail(email),
      action: "/email/change/verify",
      resendAction: "/email/change/resend",
      backHref: "/email/change",
      error,
      notice,
    }),
    { status: error ? 400 : 200 },
  );

async function sendChangeCode(c: C, newEmail: string): Promise<string | null> {
  const limited = await otpThrottle(c, newEmail);
  if (limited) return limited;
  try {
    // ほかの会員が使っているアドレスでも同じ応答（コードは送られない）
    await c.get("auth").api.requestEmailChangeEmailOTP({ body: { newEmail }, headers: c.req.raw.headers });
  } catch (e) {
    console.error("確認コードの送信に失敗しました", e);
    return "コードを送れませんでした。メールアドレスを確かめて、もう一度お試しください。";
  }
  return null;
}

app.get("/email/change", async (c) => {
  if (!mailEnabled(c.env)) return c.redirect("/mypage");
  const s = await requireFresh(c, "/email/change", "メールアドレスの登録・変更");
  if (s instanceof Response) return s;
  return emailChangeEntry(c);
});

app.post("/email/change", async (c) => {
  if (!mailEnabled(c.env)) return c.redirect("/mypage");
  const s = await requireFresh(c, "/email/change", "メールアドレスの登録・変更");
  if (s instanceof Response) return s;
  const newEmail = String((await c.req.parseBody()).email ?? "").trim().toLowerCase();
  if (!isEmail(newEmail)) return emailChangeEntry(c, "メールアドレスの形式を確かめてください。", newEmail);
  if (newEmail === s.user.email.toLowerCase()) return emailChangeEntry(c, "今と同じメールアドレスです。", newEmail);
  const error = await sendChangeCode(c, newEmail);
  if (error) return emailChangeEntry(c, error, newEmail);
  await setSignedCookie(c, CHANGE_COOKIE, newEmail, c.env.BETTER_AUTH_SECRET, otpCookieOpts(c));
  return c.redirect("/email/change/code");
});

async function changeEmailFromCookie(c: C): Promise<string | null> {
  const value = await getSignedCookie(c, c.env.BETTER_AUTH_SECRET, CHANGE_COOKIE);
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
  const error = await sendChangeCode(c, email);
  return emailChangeCode(c, email, error, error ? null : "コードを再送しました。");
});

app.post("/email/change/verify", async (c) => {
  const s = await requireFresh(c, "/email/change", "メールアドレスの登録・変更");
  if (s instanceof Response) return s;
  const newEmail = await changeEmailFromCookie(c);
  if (!newEmail) return c.redirect("/email/change");
  const otp = String((await c.req.parseBody()).otp ?? "").trim();
  if (!/^\d{6}$/.test(otp)) return emailChangeCode(c, newEmail, "6桁の数字を入力してください。");
  const res = await c.get("auth").api.changeEmailEmailOTP({ body: { newEmail, otp }, headers: c.req.raw.headers, asResponse: true });
  if (!res.ok) {
    const err = await apiError(res);
    const message = err.message === "Email already in use" ? "このメールアドレスは、すでに別の会員情報で使われています。" : otpError(err.code);
    return emailChangeCode(c, newEmail, message);
  }
  deleteCookie(c, CHANGE_COOKIE, { path: "/", secure: isSecure(c.env) });
  return redirectWithCookies(c, "/mypage?done=email", res.headers);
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
  deleteCookie(c, deviceCookieName(c.env), { path: "/", secure: isSecure(c.env) });
  return redirectWithCookies(c, "/?done=deleted", res.headers);
});

app.notFound((c) =>
  render(c, "ページが見つかりません", v.messageBody({ heading: "ページが見つかりません", text: "URLを確かめてください。", href: "/", link: "トップへ" }), { status: 404 }),
);

app.onError((err, c) => {
  // 他サイトからのフォーム送信（csrf）などは、その状態コードのまま返す
  if (err instanceof HTTPException) {
    return c.html(
      v.layout({
        title: "受け付けられませんでした",
        app: c.env.APP_NAME,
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
      app: c.env.APP_NAME,
      body: v.messageBody({ heading: "エラーが発生しました", text: "時間をおいて、もう一度お試しください。", href: "/", link: "トップへ" }),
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
  console.log("cleanup", results.map((r) => r.meta.changes));
}

export default {
  // ローカル開発では、iPhone など同じネットワークの端末から開いたときも動くよう BASE_URL を合わせる（src/dev-origin.ts）
  fetch: (req, env, ctx) => app.fetch(req, envForRequest(req, env), ctx),
  scheduled: (_controller, env, ctx) => ctx.waitUntil(cleanup(env)),
} satisfies ExportedHandler<Env>;

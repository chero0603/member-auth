// 応答に付けるヘッダー（CSP は画面ごとに src/http/render.ts で選ぶ）
const FORM_ACTION = "'self' https://access.line.me https://accounts.google.com";
export const CSP_BASE = `default-src 'none'; style-src 'self'; img-src 'self' data:; form-action ${FORM_ACTION}; frame-ancestors 'none'; base-uri 'none'`;
export const CSP_PASSKEY = `${CSP_BASE}; script-src 'self'; connect-src 'self'`;
export const CSP_SCRIPT = `${CSP_BASE}; script-src 'self'`;
export const CSP_TURNSTILE = `${CSP_BASE}; script-src 'self' https://challenges.cloudflare.com; frame-src https://challenges.cloudflare.com; connect-src https://challenges.cloudflare.com`;
/** 同じ画面で両方を使うとき（管理画面のログイン）。パスキーの API は自分のサイトにある */
export const CSP_PASSKEY_TURNSTILE = `${CSP_TURNSTILE} 'self'`;

/** すべての応答に付けるヘッダー（CSP・HSTS・Cache-Control は応答ごとに決める） */
export const SECURITY_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Cross-Origin-Opener-Policy": "same-origin",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=()",
};

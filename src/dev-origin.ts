// ローカル開発で、同じネットワークの別の端末（iPhone など）からも開けるようにする。
//
// アプリは BASE_URL の Origin と一致するリクエストしか受け付けない（CSRF 対策・Better Auth・パスキー）。
// そのままだと http://192.168.x.x:8787 で開いた iPhone からのフォーム送信は 403 になるため、
// BASE_URL が http://localhost / 127.0.0.1 のとき（= ローカル開発）に限り、
// LAN 内のアドレスで来たリクエストは、その Origin を BASE_URL として扱う。
// 本番（BASE_URL が https://...）では何もしない。
import type { Env } from "./env";

/** 自分の PC を指すホスト名か */
const isLoopbackHost = (hostname: string) => hostname === "localhost" || /^127(\.\d{1,3}){3}$/.test(hostname);

/** 同じネットワーク内のホスト名か（プライベート IPv4 と mDNS の *.local） */
function isLanHost(hostname: string): boolean {
  if (hostname.endsWith(".local")) return true;
  const m = hostname.match(/^(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/);
  if (!m) return false;
  const [a, b] = [Number(m[1]), Number(m[2])];
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

/** BASE_URL がローカル開発用（http://localhost:xxxx など）か */
export function isLocalBaseUrl(baseUrl: string): boolean {
  try {
    const u = new URL(baseUrl);
    return /^https?:$/.test(u.protocol) && isLoopbackHost(u.hostname);
  } catch {
    return false;
  }
}

/** 開発中の URL か（localhost、または envForRequest で差し替えた LAN のアドレス） */
export function isDevUrl(baseUrl: string): boolean {
  try {
    const u = new URL(baseUrl);
    return /^https?:$/.test(u.protocol) && (isLoopbackHost(u.hostname) || isLanHost(u.hostname));
  } catch {
    return false;
  }
}

/** ローカル開発中に LAN のアドレスで来たリクエストなら、BASE_URL をそのアドレスに差し替えた env を返す */
export function envForRequest(req: Request, env: Env): Env {
  if (!isLocalBaseUrl(env.BASE_URL)) return env;
  const url = new URL(req.url);
  if (url.protocol !== "http:" || !isLanHost(url.hostname)) return env;
  return { ...env, BASE_URL: url.origin };
}

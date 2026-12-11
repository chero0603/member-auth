// ローカル開発で、同じネットワークの別の端末（iPhone など）からも開けるようにする。
//
// アプリは BASE_URL の Origin と一致するリクエストしか受け付けない（CSRF 対策・Better Auth・パスキー）。
// そのままだと http://192.168.x.x:8787 で開いた iPhone からのフォーム送信は 403 になるため、
// BASE_URL が http://localhost / 127.0.0.1 のとき（= ローカル開発）に限り、
// LAN 内のアドレスで来たリクエストは、その Origin を BASE_URL として扱う。
// 本番（BASE_URL が https://...）では何もしない。
// あわせて、npm run dev の起動時に出す、送信方法が console のときの案内もここで作る（同じ isLocalBaseUrl で判断するため）。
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

/**
 * BASE_URL がローカル開発用（http://localhost:xxxx など）か。LAN のアドレスに差し替える前の BASE_URL を渡す。
 * BASE_URL そのものが LAN のアドレスや *.local のときは、ローカル開発として扱わない
 */
export function isLocalBaseUrl(baseUrl: string): boolean {
  try {
    const u = new URL(baseUrl);
    return /^https?:$/.test(u.protocol) && isLoopbackHost(u.hostname);
  } catch {
    return false;
  }
}

/** ローカル開発中に LAN のアドレスで来たリクエストなら、BASE_URL の代わりにそのアドレスを返す */
export function baseUrlForRequest(req: Request, baseUrl: string): string {
  if (!isLocalBaseUrl(baseUrl)) return baseUrl;
  const url = new URL(req.url);
  if (url.protocol !== "http:" || !isLanHost(url.hostname)) return baseUrl;
  return url.origin;
}

/**
 * npm run dev の起動時に出す、送信方法が console のときの案内（scripts/dev.mjs）。console は BASE_URL が localhost の
 * ときだけ使える（src/config.ts。同じ isLocalBaseUrl で判断する）。そうでなければ off になり、メールでのログインや SMS の
 * 機能が画面に出ないので、そのことと直し方を伝える。Docker を使わない起動（npm run dev:nodocker）は、送信方法を
 * --var で console にし、Mailpit も起動しないので、Mailpit を使うには Docker を使う npm run dev で起動すると伝える。
 * localhost なら、ターミナルに出ることを伝える（Docker を使わない起動は、ターミナルに出すための設定なので伝えない）
 */
export function consoleTransportNotice(
  name: "MAIL_TRANSPORT" | "SMS_TRANSPORT",
  baseUrl: string,
  opts: { varsFile: string; port: number; noDocker: boolean },
): string | null {
  const what = name === "MAIL_TRANSPORT" ? "メール" : "SMS";
  if (!isLocalBaseUrl(baseUrl)) {
    const feature = name === "MAIL_TRANSPORT" ? "メールでのログイン" : "SMS";
    const fix = opts.noDocker
      ? `BASE_URL を http://localhost:${opts.port} にするか、Docker を使う npm run dev で起動して ${opts.varsFile} を ${name}=mailpit にしてください。`
      : `BASE_URL を http://localhost:${opts.port} にするか、${opts.varsFile} を ${name}=mailpit にしてください。`;
    return (
      `${name}=console ですが、BASE_URL（${baseUrl || "未設定"}）が localhost ではないため、${what}の送信方法は off になり、` +
      `${feature}の機能は画面に出ません。${fix}`
    );
  }
  if (opts.noDocker) return null;
  return `${name}=console のため、${what}は Mailpit に届かず、このターミナルに出ます。Mailpit で受け取るには ${opts.varsFile} を ${name}=mailpit にしてください。`;
}

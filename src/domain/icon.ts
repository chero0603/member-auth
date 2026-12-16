// アイコンの画像の受け付け（docs/rules.md「ユーザーネームとアイコン」）。サーバーが受け取った画像を確かめるときに使う。
// 画面の側（src/client/icon-rules.client.js）も、選んだ画像を同じ規則で確かめる。両者が同じ結果になることは test/icon.test.ts が確かめる
import type { Limit } from "./throttle.ts";

/** 受け付ける画像の大きさの上限（10MB） */
export const ICON_MAX_BYTES = 10 * 1024 * 1024;
/** 受け付ける画像の縦横の上限（ピクセル） */
const ICON_MAX_SIDE = 12000;
/** 受け付ける画像の縦×横の上限（Cloudflare Images が変換できる入力の上限。超えると 9413 で断られる） */
const ICON_MAX_PIXELS = 100_000_000;
/** 保存するアイコンの縦横（ピクセル）。保存する前に、必ずこの大きさの WebP に作り直す */
export const ICON_SIZE = 512;
/** アイコンの登録の回数の上限（同じ会員は 1 日 20 回まで） */
export const ICON_DAILY_LIMIT: Limit = { windowSec: 24 * 3600, max: 20 };

export type IconType = "image/jpeg" | "image/png" | "image/webp" | "image/gif";

const ascii = (text: string) => [...new TextEncoder().encode(text)];
/** 形式ごとの先頭の印（WebP は RIFF のあと、8 バイト目から WEBP） */
const JPEG = [0xff, 0xd8, 0xff];
const PNG = [0x89, ...ascii("PNG\r\n"), 0x1a, 0x0a];
const GIF = [ascii("GIF87a"), ascii("GIF89a")];
const RIFF = ascii("RIFF");
const WEBP = ascii("WEBP");

/** 先頭のバイトが、at の位置から sig と同じか（head が短ければ、足りない位置は undefined で一致しない） */
const startsWith = (head: Uint8Array, sig: number[], at = 0) => sig.every((b, i) => head[at + i] === b);

/** 画像の形式。拡張子や送られた種類ではなく、中身の先頭のバイトで決める。受け付けない形式なら null */
export function iconType(head: Uint8Array): IconType | null {
  if (startsWith(head, JPEG)) return "image/jpeg";
  if (startsWith(head, PNG)) return "image/png";
  if (GIF.some((sig) => startsWith(head, sig))) return "image/gif";
  if (startsWith(head, RIFF) && startsWith(head, WEBP, 8)) return "image/webp";
  return null;
}

/** 選んだ・送られた画像を断る理由（size はバイト数、head は先頭の 12 バイト以上）。受け付けるなら null */
export function iconFileError(size: number, head: Uint8Array): string | null {
  if (size === 0) return "画像を選んでください。";
  if (size > ICON_MAX_BYTES) return "画像が大きすぎます。10MB 以下の画像を選んでください。";
  if (!iconType(head)) return "JPEG・PNG・WebP・GIF の画像を選んでください。SVG などほかの形式は使えません。";
  return null;
}

/** 縦横のピクセル数で断る理由。受け付けるなら null */
export function iconPixelsError(width: number, height: number): string | null {
  if (width > ICON_MAX_SIDE || height > ICON_MAX_SIDE || width * height > ICON_MAX_PIXELS)
    return "画像の縦横が大きすぎます。縦横それぞれ 12,000 ピクセル以下で、縦×横が 1 億ピクセル以下の画像を選んでください。";
  return null;
}

/**
 * Images が入力の画像のせいで断ったときの番号（画像でない 9412、画素が多すぎる 9413、対応しない形式 9520、読めない 9523。
 * https://developers.cloudflare.com/images/reference/troubleshooting/ と @cloudflare/workers-types の ImagesBinding.info）
 */
const BROKEN_CODES = new Set<number | undefined>([9412, 9413, 9520, 9523]);

/**
 * Images の誤りの番号から、会員に何を案内するか。画像のせいなら別の画像を選んでもらう（broken）。
 * 使える量の上限（9422）・障害・番号の無い誤りは、時間をおいてもらう（unavailable）
 */
export type IconFailure = "broken" | "unavailable";
export const iconImagesFailure = (code: number | undefined): IconFailure =>
  BROKEN_CODES.has(code) ? "broken" : "unavailable";

export const ICON_BROKEN = "画像を読み込めませんでした。壊れていないか確かめるか、別の画像を選んでください。";
export const ICON_UNAVAILABLE =
  "ただいまアイコンを登録できません。今のアイコンはそのままです。時間をおいて、もう一度お試しください。";
export const ICON_DELETE_UNAVAILABLE =
  "ただいまアイコンを削除できません。今のアイコンはそのままです。時間をおいて、もう一度お試しください。";
export const ICON_DAILY_MAX = "アイコンの登録は1日20回までです。時間をおいて（最長24時間）、もう一度お試しください。";

/** 新規登録で LINE・Google の画像を取りに行く時間の上限（ミリ秒）。過ぎたら取り込まずに登録を終える */
export const ICON_FETCH_TIMEOUT_MS = 3000;

/** 取り込む LINE・Google の画像の配信元（https のこのホストだけ。docs/security.md の (13)） */
const ICON_SOURCE_HOSTS = {
  google: /^lh[3-6]\.googleusercontent\.com$/,
  line: /^profile\.line-scdn\.net$/,
} as const;

/**
 * 新規登録で取り込む LINE・Google の画像の URL（プロフィールの picture）。その配信元の https の URL（既定のポート、
 * 利用者名・パスワードなし）でなければ null（ほかの場所へ取りに行かないように）
 */
export function iconSourceUrl(providerId: keyof typeof ICON_SOURCE_HOSTS, raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const url = URL.parse(raw);
  if (!url || url.protocol !== "https:" || url.port || url.username || url.password) return null;
  return ICON_SOURCE_HOSTS[providerId].test(url.hostname) ? url.href : null;
}

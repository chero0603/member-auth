// 端末名・地域名・日時の表示
import { z } from "zod";

// User-Agent を「iPhone・Safari」のような利用者が読める端末名に変換する
export function deviceLabel(ua: string | null | undefined): string {
  if (!ua) return "不明な端末";
  const os = /iPhone/.test(ua)
    ? "iPhone"
    : /iPad/.test(ua)
      ? "iPad"
      : /Android/.test(ua)
        ? "Android"
        : /Windows/.test(ua)
          ? "Windows"
          : /CrOS/.test(ua)
            ? "Chromebook"
            : /Macintosh|Mac OS X/.test(ua)
              ? "Mac"
              : /Linux/.test(ua)
                ? "Linux"
                : "不明な端末";
  const browser = /\bLine\//.test(ua)
    ? "LINEアプリ"
    : /\bEdg(A|iOS)?\//.test(ua)
      ? "Edge"
      : /FxiOS|Firefox\//.test(ua)
        ? "Firefox"
        : /SamsungBrowser/.test(ua)
          ? "Samsung Internet"
          : /CriOS|Chrome\//.test(ua)
            ? "Chrome"
            : /Safari\//.test(ua)
              ? "Safari"
              : "ブラウザ";
  return `${os}・${browser}`;
}

const PREFECTURES = [
  "北海道",
  "青森県",
  "岩手県",
  "宮城県",
  "秋田県",
  "山形県",
  "福島県",
  "茨城県",
  "栃木県",
  "群馬県",
  "埼玉県",
  "千葉県",
  "東京都",
  "神奈川県",
  "新潟県",
  "富山県",
  "石川県",
  "福井県",
  "山梨県",
  "長野県",
  "岐阜県",
  "静岡県",
  "愛知県",
  "三重県",
  "滋賀県",
  "京都府",
  "大阪府",
  "兵庫県",
  "奈良県",
  "和歌山県",
  "鳥取県",
  "島根県",
  "岡山県",
  "広島県",
  "山口県",
  "徳島県",
  "香川県",
  "愛媛県",
  "高知県",
  "福岡県",
  "佐賀県",
  "長崎県",
  "熊本県",
  "大分県",
  "宮崎県",
  "鹿児島県",
  "沖縄県",
];

// 項目ごとに、文字列でなければ無いものとして扱う（ほかの項目は使う）
const cfSchema = z.object({
  country: z.string().optional().catch(undefined),
  regionCode: z.string().optional().catch(undefined),
});

// Cloudflare がリクエストに付ける位置情報から、都道府県（国外は国コード）を返す
export function regionLabel(cf: unknown): string | null {
  const parsed = cfSchema.safeParse(cf);
  if (!parsed.success) return null;
  const { country, regionCode } = parsed.data;
  if (country === "JP") {
    const n = Number(regionCode);
    return Number.isInteger(n) && n >= 1 && n <= 47 ? (PREFECTURES[n - 1] ?? "日本国内") : "日本国内";
  }
  return country ? `国外（${country}）` : null;
}

export function formatJst(date: Date): string {
  return new Intl.DateTimeFormat("ja-JP", {
    timeZone: "Asia/Tokyo",
    year: "numeric",
    month: "long",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
}

const jstTime = new Intl.DateTimeFormat("ja-JP", { timeZone: "Asia/Tokyo", hour: "2-digit", minute: "2-digit" });
const jstDate = new Intl.DateTimeFormat("ja-JP", { timeZone: "Asia/Tokyo", dateStyle: "short" });

/**
 * 今から sec 秒後に再開できる時刻（日本時間の HH:MM）。今日でなければ「明日 」を前に付ける。
 * 回数制限の期間は最長 1 日なので、再開は今日か明日のどちらか（docs/rules.md「確認コードの再送」）
 */
export function resumeTime(sec: number): string {
  const now = Date.now();
  const at = now + sec * 1000;
  const time = jstTime.format(at);
  return jstDate.format(at) === jstDate.format(now) ? time : `明日 ${time}`;
}

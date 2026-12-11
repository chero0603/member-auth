// 電話番号の扱い。SMS を送れるのは日本の携帯電話番号（070・080・090）だけにする。
// 固定電話や海外の番号を受け付けないのは、SMS が届かないことに加え、
// 高額な国際 SMS を大量に送らせる不正（SMS ポンピング）を防ぐため。

/** 入力された番号を E.164 形式（+819012345678）にする。日本の携帯電話番号でなければ null */
export function normalizePhone(input: string): string | null {
  // 全角数字・ハイフン・空白・括弧を除く
  const digits = input
    .replace(/[０-９]/g, (d) => String.fromCharCode(d.charCodeAt(0) - 0xfee0))
    .replace(/[\s\-‐－ー−()（）]/g, "");
  const national = digits.startsWith("+81")
    ? `0${digits.slice(3)}`
    : digits.startsWith("81") && digits.length === 12
      ? `0${digits.slice(2)}`
      : digits;
  if (!/^0[789]0\d{8}$/.test(national)) return null;
  return `+81${national.slice(1)}`;
}

/** Better Auth に渡す前の確認（normalizePhone の出力と同じ形か） */
export const isJpMobileE164 = (phone: string) => /^\+81[789]0\d{8}$/.test(phone);

/** 画面に出す形（090-1234-5678） */
export function formatPhone(e164: string): string {
  const n = `0${e164.slice(3)}`;
  return `${n.slice(0, 3)}-${n.slice(3, 7)}-${n.slice(7)}`;
}

/** 画面に出す形。未登録なら null */
export const formatPhoneOrNull = (e164: string | null) => (e164 ? formatPhone(e164) : null);

/** 一部を伏せた形（090-****-5678） */
export function maskPhone(e164: string): string {
  const f = formatPhone(e164);
  return `${f.slice(0, 4)}****${f.slice(8)}`;
}

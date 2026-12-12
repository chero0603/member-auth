// 電話番号の扱い。受け付けるのは日本の携帯電話番号（070・080・090 で始まる 11 桁）だけで、ハイフンなしの 11 桁で持つ。
// 電話番号は連絡先で、確認コードでは確かめない（README「メールアドレス・電話番号・お名前を必須にする」）

/** 入力された番号をハイフンなしの 11 桁（09012345678）にする。日本の携帯電話番号でなければ null */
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
  return /^0[789]0\d{8}$/.test(national) ? national : null;
}

/** 一部を伏せた形（090****5678） */
export const maskPhone = (phone: string) => `${phone.slice(0, 3)}****${phone.slice(-4)}`;

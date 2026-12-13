// お名前の読み（セイ・メイ）。全角カタカナで持つ（docs/rules.md「メールアドレス・電話番号・お名前を必須にする」）

const MAX = 30;

/**
 * 入力をカタカナの形にそろえる。半角カナ・全角英数は NFKC で全角・半角に、ひらがな（ゔ・ゝ・ゞ を含む）はカタカナに直し、
 * 前後の空白を除いて、途中の空白は 1 つにまとめる。カタカナでない文字は残す（検査で断る）
 */
export function normalizeKana(value: unknown): string {
  return (typeof value === "string" ? value : "")
    .normalize("NFKC")
    .replace(/[ぁ-ゖゝゞ]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) + 0x60))
    .trim()
    .replace(/\s+/g, " ");
}

/** カタカナ（長音「ー」・中点「・」・繰り返し記号を含む）と、途中の空白だけ */
const KANA = /^[ァ-ヺ・ーヽヾ]+(?: [ァ-ヺ・ーヽヾ]+)*$/;

/** 整形したカナ。受け付けない形（空・カタカナ以外・31 文字以上）なら null */
export function cleanKana(value: unknown): string | null {
  const s = normalizeKana(value);
  return s.length <= MAX && KANA.test(s) ? s : null;
}

/** 受け付けないときに画面に出す文（label は欄の名前）。受け付けるなら null */
export function kanaError(label: string, value: unknown): string | null {
  const s = normalizeKana(value);
  if (!s) return `${label}を入力してください。`;
  if (!KANA.test(s)) return `${label}はカタカナで入力してください。`;
  if (s.length > MAX) return `${label}は${MAX}文字以内で入力してください。`;
  return null;
}

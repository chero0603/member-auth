// 電話番号の扱い。受け付けるのは日本の携帯電話番号（070・080・090 で始まる 11 桁）だけで、ハイフンなしの 11 桁で持つ。
// 電話番号は連絡先で、確認コードでは確かめない（docs/rules.md「メールアドレス・電話番号・お名前を必須にする」）
import { mobilePhone } from "./fields.ts";

/** 入力された番号をハイフンなしの 11 桁（09012345678）にする。日本の携帯電話番号でなければ null（整形の規則は src/domain/fields.ts） */
export const normalizePhone = (input: string): string | null => mobilePhone(input);

/** 一部を伏せた形（090****5678） */
export const maskPhone = (phone: string) => `${phone.slice(0, 3)}****${phone.slice(-4)}`;

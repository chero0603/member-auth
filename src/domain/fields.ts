// 入力欄の整形と検査（docs/rules.md「会員登録の流れ」）。サーバーが送られた値を確かめるときに使う。
// 画面の側（src/client/field-rules.client.js）も同じ規則で動く。両者が同じ結果になることは test/field-rules.test.ts が確かめる
import { isEmail } from "./email.ts";
import { kanaError, normalizeKana } from "./kana.ts";

/** 欄の種類。ユーザーネーム、姓・名（name）、セイ・メイ（kana）、メールアドレス、携帯電話番号、確認コード */
export type FieldRule = "username" | "name" | "kana" | "email" | "phone" | "code";

const NAME_MAX = 30;
const text = (value: unknown) => (typeof value === "string" ? value : "");

const forbidden = /[<>\p{Cc}\p{Zl}\p{Zp}\p{Bidi_Control}]/gu;
const graphemes = new Intl.Segmenter("ja");
const normalizeUsername = (value: unknown) =>
  text(value)
    .replace(/\p{Zs}+/gu, " ")
    .replace(/^ | $/g, "");
// 未割り当て文字（\p{Cn}）も見えない文字に数える。画面は未割り当て文字を見える文字に数え、文字数も数えない（ブラウザーの
// 文字データが古いと結果が変わるため）。そのため、未割り当て文字が関わる名前と文字数は、送信時にここで確定する
const hasVisibleCharacter = (s: string) =>
  Boolean(s.replace(/[\p{Default_Ignorable_Code_Point}\p{M}\p{Z}\u2800\p{C}]/gu, ""));
function usernameError(label: string, value: unknown) {
  const s = normalizeUsername(value);
  if (s.search(forbidden) !== -1) return `${label}に「<」「>」や制御文字、文字の向きを変える文字は使えません。`;
  if (!hasVisibleCharacter(s)) return `${label}に見える文字を入力してください。`;
  let count = 0;
  for (const _ of graphemes.segment(s)) {
    if (++count > NAME_MAX) return `${label}は30文字以内で入力してください。`;
  }
  return null;
}

export function lineUsername(value: unknown) {
  const s = normalizeUsername(text(value).replace(forbidden, ""));
  let result = "";
  let count = 0;
  for (const part of graphemes.segment(s)) {
    if (++count > NAME_MAX) break;
    result += part.segment;
  }
  return hasVisibleCharacter(result) ? normalizeUsername(result) : undefined;
}

/** 姓・名: 全角英数を半角に（NFKC）、前後の空白を除き、途中の空白を 1 つにまとめる */
const normalizeName = (value: unknown) => text(value).normalize("NFKC").trim().replace(/\s+/g, " ");

function nameError(label: string, value: unknown): string | null {
  const s = normalizeName(value);
  if (!s) return `${label}を入力してください。`;
  if (s.length > NAME_MAX) return `${label}は${NAME_MAX}文字以内で入力してください。`;
  if (/[\p{Cc}<>]/u.test(s)) return `${label}に「<」「>」や制御文字は使えません。`;
  return null;
}

/** メールアドレス: 全角を半角に（NFKC）、前後の空白を除き、大文字を小文字に */
const normalizeEmail = (value: unknown) => text(value).normalize("NFKC").trim().toLowerCase();

function emailError(label: string, value: unknown): string | null {
  const s = normalizeEmail(value);
  if (!s) return `${label}を入力してください。`;
  if (!isEmail(s)) return `${label}は、taro@example.com のような形で入力してください。`;
  return null;
}

/** 電話番号: 全角数字を半角に、ハイフン・空白・括弧を除き、+81・81 で始まるものは 0 で始まる形にする */
function normalizePhoneInput(value: unknown): string {
  const digits = text(value)
    .replace(/[０-９]/g, (d) => String.fromCharCode(d.charCodeAt(0) - 0xfee0))
    .replace(/[\s\-‐－ー−()（）]/g, "");
  if (digits.startsWith("+81")) return `0${digits.slice(3)}`;
  if (digits.startsWith("81") && digits.length === 12) return `0${digits.slice(2)}`;
  return digits;
}

/** 受け付ける携帯電話番号（070・080・090 で始まる 11 桁） */
const MOBILE = /^0[789]0\d{8}$/;

function phoneError(label: string, value: unknown): string | null {
  const s = normalizePhoneInput(value);
  if (!s) return `${label}を入力してください。`;
  if (!MOBILE.test(s)) return `${label}は、070・080・090 で始まる11桁の番号を入力してください。`;
  return null;
}

/** 確認コード: 全角数字を半角に（NFKC）、空白を除く */
const normalizeCode = (value: unknown) => text(value).normalize("NFKC").replace(/\s+/g, "");

function codeError(label: string, value: unknown): string | null {
  const s = normalizeCode(value);
  if (!s) return `${label}を入力してください。`;
  if (!/^\d{6}$/.test(s)) return `${label}は6桁の数字で入力してください。`;
  return null;
}

/** 欄の種類ごとの整形。受け付けない値も、区切りや全角などは直した形にする（画面で入力し直しやすくするため） */
export function normalizeField(rule: FieldRule, value: unknown): string {
  switch (rule) {
    case "username":
      return normalizeUsername(value);
    case "name":
      return normalizeName(value);
    case "kana":
      return normalizeKana(value);
    case "email":
      return normalizeEmail(value);
    case "phone":
      return normalizePhoneInput(value);
    case "code":
      return normalizeCode(value);
  }
}

/** 欄の種類ごとの誤りの文（label は欄の名前）。受け付けるなら null */
export function fieldError(rule: FieldRule, label: string, value: unknown): string | null {
  switch (rule) {
    case "name":
      return nameError(label, value);
    case "username":
      return usernameError(label, value);
    case "kana":
      return kanaError(label, value);
    case "email":
      return emailError(label, value);
    case "phone":
      return phoneError(label, value);
    case "code":
      return codeError(label, value);
  }
}

/** 受け付ける携帯電話番号を、ハイフンなしの 11 桁で返す。受け付けなければ null（src/domain/phone.ts から使う） */
export const mobilePhone = (value: unknown) => {
  const s = normalizePhoneInput(value);
  return MOBILE.test(s) ? s : null;
};

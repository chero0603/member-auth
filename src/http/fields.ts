// 画面で使う入力欄の定義（ラベル・決まり・ヒント・自動入力）と、送られた値の確かめ。HTML にするのは views/fields.ts
import { z } from "zod";
import { type FieldRule, fieldError } from "../domain/fields.ts";

/** 誤りに添える案内のリンク（お問い合わせ先など）。text のあとに、label のリンクを続ける */
export type ErrorHelp = { text: string; href: string; label: string };

/** 送ったときの誤り。field は誤りのある欄の id（欄に結び付かない誤りは null） */
export type FieldError = { field: string | null; message: string; help?: ErrorHelp | undefined };

export type FieldSpec = {
  id: string;
  label: string;
  rule: FieldRule;
  hint: string;
  type?: "text" | "email" | "tel";
  autocomplete?: string;
  inputmode?: "text" | "email" | "tel" | "numeric";
  maxlength?: number;
  /** 確認コードの欄（文字を広げて見やすくする） */
  code?: boolean;
};

const KANA_HINT = "ひらがなで入力しても、カタカナに直します";

/** 画面で使う欄の決まり（ラベル・ヒント・自動入力）。どのフォームでも同じ欄は同じ見た目にする */
export const FIELDS = {
  username: {
    id: "username",
    label: "ユーザーネーム",
    rule: "username",
    hint: "1〜30文字。日本語、記号、絵文字が使えます。",
    autocomplete: "nickname",
  },
  familyName: {
    id: "familyName",
    label: "姓",
    rule: "name",
    hint: "例：山田",
    autocomplete: "family-name",
    maxlength: 30,
  },
  givenName: {
    id: "givenName",
    label: "名",
    rule: "name",
    hint: "例：太郎",
    autocomplete: "given-name",
    maxlength: 30,
  },
  familyNameKana: {
    id: "familyNameKana",
    label: "セイ",
    rule: "kana",
    hint: `例：ヤマダ。${KANA_HINT}`,
    maxlength: 30,
  },
  givenNameKana: {
    id: "givenNameKana",
    label: "メイ",
    rule: "kana",
    hint: `例：タロウ。${KANA_HINT}`,
    maxlength: 30,
  },
  tenantName: {
    id: "name",
    label: "事業者名",
    rule: "username",
    hint: "1〜30文字。例：さくらゴルフ倶楽部",
    autocomplete: "organization",
    maxlength: 30,
  },
  reason: {
    id: "reason",
    label: "理由",
    rule: "username",
    hint: "1〜30文字。例：問い合わせ番号 1234、本人確認済み。お名前・連絡先などの個人情報は書かないでください（操作の記録に残ります）。",
    maxlength: 30,
  },
  email: {
    id: "email",
    label: "メールアドレス",
    rule: "email",
    hint: "例：taro@example.com",
    type: "email",
    autocomplete: "email",
    inputmode: "email",
  },
  phone: {
    id: "phone",
    label: "携帯電話番号",
    rule: "phone",
    hint: "例：09012345678（ハイフンなしの11桁。入れても取り除きます）",
    type: "tel",
    autocomplete: "tel-national",
    inputmode: "tel",
  },
  otp: {
    id: "otp",
    label: "確認コード",
    rule: "code",
    hint: "メールに届いた6桁の数字",
    autocomplete: "one-time-code",
    inputmode: "numeric",
    maxlength: 12,
    code: true,
  },
} satisfies Record<string, FieldSpec>;

/** 欄に結び付く誤り（message が null なら誤りなし） */
export const errorOn = (field: string, message: string | null): FieldError[] => (message ? [{ field, message }] : []);

/** 欄に結び付かない誤り（送信の失敗など。message が null なら誤りなし） */
export const pageError = (message: string | null): FieldError[] => (message ? [{ field: null, message }] : []);

/** 送られた値を、欄の決まりで確かめる。誤りのある欄だけを返す */
export const checkFields = (specs: FieldSpec[], values: Record<string, string>): FieldError[] =>
  specs.flatMap((s) => {
    const message = fieldError(s.rule, s.label, values[s.id]);
    return message ? [{ field: s.id, message }] : [];
  });

/** 招待や変更の宛先のメールアドレスを確かめる。Better Auth がコードを送れない形（ピリオドの連続など）も、使えないので断る */
export const checkSendableEmail = (email: string): FieldError[] => {
  const invalid = checkFields([FIELDS.email], { email });
  if (invalid.length || z.email().safeParse(email).success) return invalid;
  return errorOn("email", "このメールアドレスは使えません。別のメールアドレスを入力してください。");
};

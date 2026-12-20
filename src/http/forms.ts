import { z } from "zod";
import { normalizeField } from "../domain/fields.ts";
import type { AppConfig } from "../config.ts";
import type { C } from "./context.ts";
import { type FieldError } from "./fields.ts";

export const field = z.string().catch("");
/** 確認コード（全角数字を半角に、空白を除く。src/domain/fields.ts） */
export const code = field.transform((v) => normalizeField("code", v));
/** メールアドレス（全角を半角に、前後の空白を除き、小文字に。src/domain/fields.ts） */
const emailField = field.transform((v) => normalizeField("email", v));
export const otpForm = z.object({ otp: code });
export const emailForm = z.object({ email: emailField });
/** 事業者名（src/features/admin/tenants.ts） */
export const reasonForm = z.object({ reason: field.transform((v) => normalizeField("username", v)) });
export const tenantForm = z.object({ name: field.transform((v) => normalizeField("username", v)) });
/** コードを送る前に Turnstile（ボット対策）を確かめるフォーム */
export const emailLoginForm = emailForm.extend({ "cf-turnstile-response": field });
export const phoneForm = z.object({ phone: field });
export const nameForm = z.object({ familyName: field, givenName: field });
export const kanaForm = z.object({ familyNameKana: field, givenNameKana: field });

export const readForm = async <T>(c: C, schema: z.ZodType<T>) => schema.parse(await c.req.parseBody());

/** ほかの会員が登録している電話番号（docs/rules.md「ほかの会員が登録している電話番号は受け付けない」） */
const PHONE_TAKEN =
  "この電話番号は、ほかの会員情報で登録されています。ご自身の別の会員情報で登録した場合は、そちらでログインしてください。";

/**
 * 電話番号がほかの会員のものだと知らせる誤り（field が null なら、欄に結び付けずにページの上に出す）。お問い合わせ先が
 * 設定されていれば、心当たりが無いとき（番号を新しく契約したときなど）の案内を添える（運営が確かめて、前の会員から外す）
 */
export function phoneTakenError(config: AppConfig, field: string | null = "phone"): FieldError[] {
  const help = config.supportUrl
    ? {
        text: "心当たりが無い場合（番号を新しく契約したときなど）は、",
        href: config.supportUrl,
        label: "お問い合わせください",
      }
    : undefined;
  return [{ field, message: PHONE_TAKEN, help }];
}

import { z } from "zod";
import { normalizeField } from "../domain/fields.ts";
import type { C } from "./context.ts";

export const field = z.string().catch("");
/** 確認コード（全角数字を半角に、空白を除く。src/domain/fields.ts） */
export const code = field.transform((v) => normalizeField("code", v));
/** メールアドレス（全角を半角に、前後の空白を除き、小文字に。src/domain/fields.ts） */
const emailField = field.transform((v) => normalizeField("email", v));
export const otpForm = z.object({ otp: code });
export const emailForm = z.object({ email: emailField });
export const phoneForm = z.object({ phone: field });
export const nameForm = z.object({ familyName: field, givenName: field });
export const kanaForm = z.object({ familyNameKana: field, givenNameKana: field });

export const readForm = async <T>(c: C, schema: z.ZodType<T>) => schema.parse(await c.req.parseBody());

/** ほかの会員が登録している電話番号（README「ほかの会員が登録している電話番号は受け付けない」） */
export const PHONE_TAKEN =
  "この電話番号は、ほかの会員情報で登録されています。ご自身の別の会員情報で登録した場合は、そちらでログインしてください。";

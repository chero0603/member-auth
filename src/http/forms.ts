import { z } from "zod";
import type { C } from "./context.ts";

export const field = z.string().catch("");
export const code = z.string().trim().catch("");
const emailField = z.string().trim().toLowerCase().catch("");
export const otpForm = z.object({ otp: code });
export const emailForm = z.object({ email: emailField });
export const phoneForm = z.object({ phone: field });
export const nameForm = z.object({ familyName: field, givenName: field });
export const kanaForm = z.object({ familyNameKana: field, givenNameKana: field });

export const readForm = async <T>(c: C, schema: z.ZodType<T>) => schema.parse(await c.req.parseBody());

export const PHONE_INVALID = "携帯電話の番号（070・080・090 で始まる11桁）を入力してください。";
/** ほかの会員が登録している電話番号（README「ほかの会員が登録している電話番号は受け付けない」） */
export const PHONE_TAKEN =
  "この電話番号は、ほかの会員情報で登録されています。ご自身の別の会員情報で登録した場合は、そちらでログインしてください。";

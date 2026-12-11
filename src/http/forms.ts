import { z } from "zod";
import type { C } from "./context.ts";

export const field = z.string().catch("");
export const code = z.string().trim().catch("");
const emailField = z.string().trim().toLowerCase().catch("");
export const turnstileToken = { "cf-turnstile-response": field };
export const otpForm = z.object({ otp: code });
export const emailForm = z.object({ email: emailField });
export const phoneForm = z.object({ phone: field });
export const nameForm = z.object({ familyName: field, givenName: field });

export const readForm = async <T>(c: C, schema: z.ZodType<T>) => schema.parse(await c.req.parseBody());

export const PHONE_INVALID = "携帯電話の番号（070・080・090 で始まる11桁）を入力してください。";

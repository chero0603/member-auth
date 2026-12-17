import {
  ICON_BROKEN,
  ICON_DAILY_LIMIT,
  ICON_DAILY_MAX,
  ICON_MAX_BYTES,
  ICON_UNAVAILABLE,
  type IconFailure,
  iconFileError,
  iconPixelsError,
} from "../domain/icon.ts";
import { z } from "zod";
import type { C } from "./context.ts";
import { checkFields, FIELDS } from "./fields.ts";
import { normalizeField } from "../domain/fields.ts";
export const profileLimit = ICON_MAX_BYTES + 64 * 1024;
export const tooBig = "画像が大きすぎます。10MB 以下の画像を選んでください。";
export const publicForm = z
  .object({
    username: z.string().optional(),
    removeIcon: z.literal("1").optional(),
    icon: z
      .union([z.instanceof(File), z.literal("")])
      .optional()
      .transform((f) => (f && (f.name || f.size) ? f : undefined)),
  })
  .transform((v) => ({ ...v, icon: v.removeIcon ? undefined : v.icon }));
export function publicName(raw: string | undefined, current: string | null | undefined) {
  const username = normalizeField("username", raw ?? current ?? "");
  return { username, errors: username ? checkFields([FIELDS.username], { username }) : [] };
}
const failed = (message: string, status: 400 | 429 | 503 = 400) => ({ message, status });
const imagesFailed = (failure: IconFailure) =>
  failure === "broken" ? failed(ICON_BROKEN) : failed(ICON_UNAVAILABLE, 503);
export async function uploadIcon(c: C, file: File, key: string, draft: boolean) {
  const problem = iconFileError(file.size, new Uint8Array(await file.slice(0, 16).arrayBuffer()));
  if (problem) return failed(problem);
  const allowed = await c.var.store.throttle.take([{ key, limit: ICON_DAILY_LIMIT }]);
  if (!allowed.ok) return failed(ICON_DAILY_MAX, 429);
  const size = await c.var.icons.size(file);
  if (typeof size === "string") return imagesFailed(size);
  const tooLarge = iconPixelsError(size.width, size.height);
  if (tooLarge) return failed(tooLarge);
  const saved = await c.var.icons.save(file, draft).catch(() => failed(ICON_UNAVAILABLE, 503));
  return typeof saved === "string" ? imagesFailed(saved) : saved;
}

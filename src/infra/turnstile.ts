// Cloudflare Turnstile（ボット対策）の確認
import { z } from "zod";

const siteverifyBody = z.object({ success: z.boolean() });

/** 秘密鍵が無ければ Turnstile を使わない（常に通す） */
export async function verifyTurnstile(secret: string | undefined, token: string, ip: string | undefined) {
  if (!secret) return true;
  if (!token) return false;
  const body = new FormData();
  body.set("secret", secret);
  body.set("response", token);
  if (ip) body.set("remoteip", ip);
  const res = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", { method: "POST", body });
  const parsed = siteverifyBody.safeParse(await res.json().catch(() => null));
  return parsed.success && parsed.data.success;
}

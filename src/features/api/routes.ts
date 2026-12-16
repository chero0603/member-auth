// Better Auth の API と、ほかのサービスから会員の状態を確かめる API
import { Hono } from "hono";
import { isPlaceholderEmail } from "../../domain/email.ts";
import { onboarded, phoneOf } from "../../domain/member.ts";
import type { AppEnv } from "../../http/context.ts";
import { getSession } from "../../http/session.ts";
import { iconPath } from "../../http/views/icon.ts";

export const api = new Hono<AppEnv>();

api.on(["GET", "POST"], "/api/auth/*", (c) => c.get("auth").handler(c.req.raw));

api.get("/api/me", async (c) => {
  const s = await getSession(c);
  if (!s) return c.json({ error: "unauthorized" }, 401);
  return c.json({
    id: s.user.id,
    username: s.user.username ?? null,
    // アイコンの画像の URL（未設定なら null）。推測できない URL で、ログインしていない人にも見える
    iconUrl: s.user.iconKey ? new URL(iconPath(s.user.iconKey), c.env.config.baseUrl).href : null,
    name: s.user.name,
    familyName: s.user.familyName ?? null,
    givenName: s.user.givenName ?? null,
    familyNameKana: s.user.familyNameKana ?? null,
    givenNameKana: s.user.givenNameKana ?? null,
    email: isPlaceholderEmail(s.user.email) ? null : s.user.email,
    emailVerified: Boolean(s.user.emailVerified),
    phoneNumber: phoneOf(s.user),
    // 会員登録（お名前とその読み・メールアドレス・電話番号）が済んでいるか。契約などの前に確かめる
    onboarded: onboarded(c.env.config, s.user),
    createdAt: s.user.createdAt,
  });
});

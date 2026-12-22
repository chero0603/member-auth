// LINE・Google から戻ったときの新規登録の始まり（docs/rules.md「会員は、必須の情報がそろって確かめられた時点で作る」）。
// Better Auth のコールバックが新しい会員を作ろうとした時点（user.validateUserInfo の create-user）で、作らずに、確かめた
// 識別子などを登録の途中の情報として D1 に置き、それを指す Cookie を渡す。Cookie は、コールバックが返す転送
// （errorCallbackURL の ?error=SIGNUP_REQUIRED）に載る。続きは新規登録の画面（src/features/signup）
import type { GenericEndpointContext } from "better-auth";
import type { AppConfig } from "../config.ts";
import { randomToken, sha256 } from "../domain/hash.ts";
import { SIGNUP_COOKIE_MAX_AGE_SEC, signUpCookieName, signUpExpiresAt, socialSignUpData } from "../domain/signup.ts";
import type { IconStore } from "./icons.ts";
import { signUpStore } from "./db/signups.ts";

/** validateUserInfo が受け取る会員の情報と、プロバイダーのプロフィール */
type Incoming = {
  user: { email?: unknown };
  oauth: { providerId: string; profile?: Record<string, unknown> | undefined };
};

export type PreviewIcon = (icons: IconStore, url: string) => Promise<string | null>;

export async function startSocialSignUp(
  db: D1Database,
  config: AppConfig,
  ctx: GenericEndpointContext,
  v: Incoming,
  icons: IconStore,
  previewIcon: PreviewIcon,
) {
  const provider = ctx.context.socialProviders.find((p) => p.id === v.oauth.providerId);
  if (!provider || !v.oauth.profile) return;
  // 識別子は Better Auth と同じ関数（accountSubject）で、確かめたトークンのプロフィールから作る。
  // LINE・Google はプロフィールだけを使う（@better-auth/core の social-providers）
  const subject = await provider.accountSubject({ tokens: {}, profile: v.oauth.profile });
  const started = socialSignUpData({
    providerId: provider.id,
    accountId: String(subject),
    email: typeof v.user.email === "string" ? v.user.email : "",
    profile: v.oauth.profile,
  });
  if (!started) return;
  const { data, picture } = started;
  const draftIcon = picture ? await previewIcon(icons, picture) : null;
  if (draftIcon) {
    data.draftIcon = draftIcon;
    data.socialIcon = true;
  }
  const token = randomToken();
  const now = new Date();
  await signUpStore(db).start(await sha256(token), data, now, signUpExpiresAt(now));
  ctx.setCookie(signUpCookieName(config), token, {
    httpOnly: true,
    secure: config.secure,
    sameSite: "lax",
    path: "/",
    maxAge: SIGNUP_COOKIE_MAX_AGE_SEC,
  });
}

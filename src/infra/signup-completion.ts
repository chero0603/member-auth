// 新規登録の完了: 会員とログイン状態（セッション）をまとめて作る（README「会員は、必須の情報がそろって確かめられた時点で作る」）。
// 画面（src/features/signup）が、登録の途中の情報と入力を確かめてから呼ぶ。SERVER_ONLY なので /api/auth では受け付けない。
// 端末の記録は、ほかのログインと同じく src/infra/auth.ts の after フックが行う（最初の端末なので通知しない）
import type { BetterAuthPlugin } from "better-auth";
import { APIError, createAuthEndpoint } from "better-auth/api";
import { setSessionCookie } from "better-auth/cookies";
import { z } from "zod";
import { SIGNUP_EMAIL_TAKEN, SIGNUP_METHOD, SIGNUP_PHONE_TAKEN } from "../domain/signup.ts";

export const SIGNUP_COMPLETE_PATH = "/signup/complete";

/** 画面が確かめて整形した値（確認済みのメールアドレス、お名前、全角カタカナの読み、ハイフンなしの電話番号） */
const body = z.object({
  email: z.string(),
  familyName: z.string(),
  givenName: z.string(),
  familyNameKana: z.string(),
  givenNameKana: z.string(),
  phoneNumber: z.string(),
});

export const signUpCompletion = {
  id: "signup-completion",
  endpoints: {
    completeSignUp: createAuthEndpoint(
      SIGNUP_COMPLETE_PATH,
      { method: "POST", body, metadata: { SERVER_ONLY: true } },
      async (ctx) => {
        const { email, phoneNumber, familyName, givenName, familyNameKana, givenNameKana } = ctx.body;
        const adapter = ctx.context.internalAdapter;
        let user;
        try {
          user = await adapter.createUser(
            {
              email,
              emailVerified: true,
              name: `${familyName} ${givenName}`,
              familyName,
              givenName,
              familyNameKana,
              givenNameKana,
              phoneNumber,
            },
            { method: SIGNUP_METHOD },
          );
        } catch (error) {
          // 一意の制約（ほかの端末で先に登録が済んだ、同時に送ったなど）に当たったときは、どちらと重なったかを返す
          if (await adapter.findUserByEmail(email)) {
            throw new APIError("CONFLICT", { code: SIGNUP_EMAIL_TAKEN, message: "Email already registered" });
          }
          const samePhone = await ctx.context.adapter.findOne({
            model: "user",
            where: [{ field: "phoneNumber", value: phoneNumber }],
          });
          if (samePhone)
            throw new APIError("CONFLICT", { code: SIGNUP_PHONE_TAKEN, message: "Phone already registered" });
          throw error;
        }
        const session = await adapter.createSession(user.id);
        await setSessionCookie(ctx, { session, user });
        return ctx.json({ ok: true });
      },
    ),
  },
} satisfies BetterAuthPlugin;

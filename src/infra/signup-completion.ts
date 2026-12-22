// 新規登録の完了: 会員・ログイン方法（LINE・Google のとき）・ログイン状態（セッション）をまとめて作る
// （docs/rules.md「会員は、必須の情報がそろって確かめられた時点で作る」）。
// 画面（src/features/signup）が、登録の途中の情報と入力を確かめてから呼ぶ。SERVER_ONLY なので /api/auth では受け付けない。
// 端末の記録は、ほかのログインと同じく src/infra/auth.ts の after フックが行う（最初の端末なので通知しない）
import type { BetterAuthPlugin, GenericEndpointContext } from "better-auth";
import { APIError, createAuthEndpoint } from "better-auth/api";
import { setSessionCookie } from "better-auth/cookies";
import { z } from "zod";
import { SIGNUP_ACCOUNT_TAKEN, SIGNUP_EMAIL_TAKEN, SIGNUP_METHOD, SIGNUP_PHONE_TAKEN } from "../domain/signup.ts";

export const SIGNUP_COMPLETE_PATH = "/signup/complete";

/**
 * 画面が確かめて整形した値（確かめたメールアドレス、お名前、全角カタカナの読み、ハイフンなしの電話番号）と、
 * LINE・Google で始めたときはそのアカウント（登録の途中の情報にある、Better Auth が確かめた識別子）
 */
const body = z.object({
  username: z.string().optional(),
  email: z.string(),
  familyName: z.string(),
  givenName: z.string(),
  familyNameKana: z.string(),
  givenNameKana: z.string(),
  phoneNumber: z.string(),
  account: z.object({ providerId: z.enum(["google", "line"]), accountId: z.string().min(1) }).optional(),
});
type Body = z.infer<typeof body>;
type Account = NonNullable<Body["account"]>;

const accountTaken = () =>
  new APIError("CONFLICT", { code: SIGNUP_ACCOUNT_TAKEN, message: "Account already registered" });

/** 会員を作る。一意の制約（ほかの端末で先に登録が済んだ、同時に送ったなど）に当たったときは、どれと重なったかを返す */
async function createMember(ctx: GenericEndpointContext, b: Body) {
  const adapter = ctx.context.internalAdapter;
  try {
    return await adapter.createUser(
      {
        email: b.email,
        emailVerified: true,
        name: `${b.familyName} ${b.givenName}`,
        username: b.username ?? null,
        familyName: b.familyName,
        givenName: b.givenName,
        familyNameKana: b.familyNameKana,
        givenNameKana: b.givenNameKana,
        phoneNumber: b.phoneNumber,
      },
      { method: SIGNUP_METHOD },
    );
  } catch (error) {
    if (await adapter.findUserByEmail(b.email)) {
      throw new APIError("CONFLICT", { code: SIGNUP_EMAIL_TAKEN, message: "Email already registered" });
    }
    const samePhone = await ctx.context.adapter.findOne({
      model: "user",
      where: [{ field: "phoneNumber", value: b.phoneNumber }],
    });
    if (samePhone) throw new APIError("CONFLICT", { code: SIGNUP_PHONE_TAKEN, message: "Phone already registered" });
    throw error;
  }
}

/**
 * 作った会員に LINE・Google のログイン方法を付ける。同時に送られて一意の索引（account_providerId_accountId_uidx）に当たったときは、
 * いま作った会員を消してから知らせる（ログイン方法の無い会員を残さない）
 */
async function attachAccount(ctx: GenericEndpointContext, userId: string, account: Account) {
  const adapter = ctx.context.internalAdapter;
  try {
    await adapter.createAccount({ userId, providerId: account.providerId, accountId: account.accountId });
  } catch (error) {
    await adapter.deleteUser(userId);
    if (await adapter.findAccountByKey(account)) throw accountTaken();
    throw error;
  }
}

export const signUpCompletion = {
  id: "signup-completion",
  endpoints: {
    completeSignUp: createAuthEndpoint(
      SIGNUP_COMPLETE_PATH,
      { method: "POST", body, metadata: { SERVER_ONLY: true } },
      async (ctx) => {
        const { account } = ctx.body;
        // 同じ LINE・Google のアカウントの会員がすでにいれば作らない
        if (account && (await ctx.context.internalAdapter.findAccountByKey(account))) throw accountTaken();
        const user = await createMember(ctx, ctx.body);
        if (account) await attachAccount(ctx, user.id, account);
        const session = await ctx.context.internalAdapter.createSession(user.id);
        await setSessionCookie(ctx, { session, user });
        return ctx.json({ ok: true, userId: user.id });
      },
    ),
  },
} satisfies BetterAuthPlugin;

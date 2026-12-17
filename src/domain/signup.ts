// 新規登録の途中（docs/rules.md「会員は、必須の情報がそろって確かめられた時点で作る」）。
// メールのコード・LINE・Google で本人を確かめた時点では会員を作らず、確かめた情報を期限つきで持つ。会員を作るのは登録の完了の処理だけ
import { z } from "zod";
import type { AppConfig } from "../config.ts";
import { isEmail, isPlaceholderEmail } from "./email.ts";
import { lineUsername } from "./fields.ts";
import { iconSourceUrl } from "./icon.ts";
import { cleanName } from "./member.ts";

/** 登録の途中の情報を持つ時間（秒） */
export const SIGNUP_TTL_SEC = 60 * 60;

/**
 * 登録の途中を指す Cookie を持つ時間（秒）。途中の情報より 1 日長くする。同じ長さにすると、期限が過ぎたときに
 * ブラウザが Cookie を捨て、期限が過ぎたことを知らせられない（Cookie はあるが情報が無い・期限切れ、で見分ける）
 */
export const SIGNUP_COOKIE_MAX_AGE_SEC = SIGNUP_TTL_SEC + 24 * 60 * 60;

/**
 * 登録を受け付けた印の期限。Cookie（登録の途中で置いた）より先に消えると、受け付けた登録を、やめた・期限切れと見分けられない
 */
export const signUpMarkExpiresAt = (now: Date) => new Date(now.getTime() + SIGNUP_COOKIE_MAX_AGE_SEC * 1000);

/** 会員の作成を止めたときの誤りの code。画面はこれを受けて、登録の途中に回す */
export const SIGNUP_REQUIRED = "SIGNUP_REQUIRED";

/** 登録の完了の処理が会員を作るときの method（Better Auth の createUser に渡す source） */
export const SIGNUP_METHOD = "signup";

/** 登録の完了の時点で、同じメールアドレス・電話番号の会員がすでにいたときの誤りの code */
export const SIGNUP_EMAIL_TAKEN = "SIGNUP_EMAIL_TAKEN";
export const SIGNUP_PHONE_TAKEN = "SIGNUP_PHONE_TAKEN";
/** 登録の完了の時点で、同じ LINE・Google のアカウントの会員がすでにいたときの誤りの code */
export const SIGNUP_ACCOUNT_TAKEN = "SIGNUP_ACCOUNT_TAKEN";

/**
 * 会員を作ってよいか（Better Auth の user.validateUserInfo）。止めるなら誤り、通すなら undefined。
 * Better Auth が自分で会員を作る経路（メールのコード、LINE・Google のコールバックなど）は、すべて止めて登録の途中に回す。
 * すでにいる会員へのログイン方法の追加（link-account）とログイン（sign-in）は止めない
 */
export function signUpGate(source: { action: string; method: string }): { error: string } | undefined {
  return source.action === "create-user" && source.method !== SIGNUP_METHOD ? { error: SIGNUP_REQUIRED } : undefined;
}

/** 新規登録を始められる LINE・Google */
const signUpProvider = z.enum(["google", "line"]);

/** 本人を確かめる前に入力してもらった内容（LINE など、メールアドレスをコードで確かめるとき） */
const enteredSchema = z.object({
  familyName: z.string(),
  givenName: z.string(),
  familyNameKana: z.string(),
  givenNameKana: z.string(),
  email: z.string(),
  phoneNumber: z.string(),
  /** コードを送った時刻（ミリ秒） */
  sentAt: z.number(),
  /** コードの代わりにお知らせを送ったか（送った時点で、ほかの会員のアドレスだった） */
  notified: z.boolean(),
});
export type SignUpEntered = z.infer<typeof enteredSchema>;

/** 登録の途中の情報（D1 に JSON で置く。src/infra/db/signups.ts） */
export const signUpDataSchema = z.object({
  /** 認証コードで確認したアドレス。旧形式の Google の値は読み込み時に下書きに戻す */
  email: z.string().optional(),
  /** コード確認後、電話番号の重複で入力し直す場合の印 */
  codeVerified: z.literal(true).optional(),
  draftEmail: z.string().optional(),
  /** LINE・Google のアカウント。識別子は Better Auth が確かめたトークンから取ったもので、フォームや URL からは受け取らない */
  account: z.object({ providerId: signUpProvider, accountId: z.string().min(1) }).optional(),
  username: z.string().optional(),
  draftIcon: z
    .string()
    .regex(/^[A-Za-z0-9_-]{43}$/)
    .optional(),
  /** お名前の下書き（Google のお名前） */
  draft: z.object({ familyName: z.string(), givenName: z.string() }).optional(),
  /** 一時画像が LINE・Google からの初期画像なら true */
  socialIcon: z.literal(true).optional(),
  /** 許可した配信元の URL。新規分は一時画像を作るときに消し、更新前の登録途中の分だけ完了時に取り込む */
  picture: z.string().optional(),
  /** メールアドレスのコードを送ったときの入力 */
  entered: enteredSchema.optional(),
  /** 入力を修正中。送信履歴を残し、前の入力での登録は止める */
  editing: z.boolean().optional(),
});
export type SignUpData = z.infer<typeof signUpDataSchema>;

/**
 * LINE・Google から戻ったときの登録の途中の情報。Google のメールは下書きにだけ使い、当サービスのコードで確かめる。
 * お名前の下書きは Google の姓・名（受け付ける形のときだけ）。画像の URL は、
 * 取り込める配信元のときだけ。
 * 登録の途中にできない（LINE・Google 以外、識別子が空）なら null
 */
export function socialSignUpData(v: {
  providerId: string;
  accountId: string;
  email: string;
  profile: Record<string, unknown>;
}): SignUpData | null {
  const providerId = signUpProvider.safeParse(v.providerId);
  if (!providerId.success || !v.accountId) return null;
  const email = v.email.normalize("NFKC").trim().toLowerCase();
  const draftEmail = providerId.data === "google" && isEmail(email) && !isPlaceholderEmail(email) ? email : null;
  const familyName = providerId.data === "google" ? cleanName(v.profile["family_name"]) : null;
  const givenName = providerId.data === "google" ? cleanName(v.profile["given_name"]) : null;
  const username = providerId.data === "line" ? lineUsername(v.profile["name"]) : undefined;
  const picture = iconSourceUrl(providerId.data, v.profile["picture"]);
  return {
    account: { providerId: providerId.data, accountId: v.accountId },
    ...(username ? { username } : {}),
    ...(draftEmail ? { draftEmail } : {}),
    ...(familyName && givenName ? { draft: { familyName, givenName } } : {}),
    ...(picture ? { picture } : {}),
  };
}

/**
 * 入力を直して送り直したとき、送り先が同じで前のコードがまだ使えるなら、送り直さない時間（有効期限5分のうち4分まで）。
 * 会員登録（/onboarding）と新規登録（/signup）で使う
 */
const CODE_REUSE_MS = 4 * 60_000;

/** まだ使えるコードを送った時刻。使えなければ undefined */
export const reusableAt = (at: number | undefined, now = Date.now()) =>
  at !== undefined && now - at <= CODE_REUSE_MS ? at : undefined;

/** 登録の途中の情報の期限 */
export const signUpExpiresAt = (now: Date) => new Date(now.getTime() + SIGNUP_TTL_SEC * 1000);

/** 登録の途中を指す Cookie の名前。HTTPS では __Host- を付ける */
export const signUpCookieName = (config: AppConfig) => (config.secure ? "__Host-signup" : "signup");

// 会員の登録状態と、使えるログイン方法の規則
import { z } from "zod";
import type { AppConfig } from "../config.ts";
import { isPlaceholderEmail } from "./email.ts";

/** 会員（Better Auth の user のうち、ここで使う項目） */
export type Member = {
  id: string;
  name: string;
  email: string;
  emailVerified: boolean;
  createdAt: Date;
  /** ハイフンなしの 11 桁（src/domain/phone.ts）。確認コードでは確かめない連絡先 */
  phoneNumber?: string | null | undefined;
  familyName?: string | null | undefined;
  givenName?: string | null | undefined;
  /** お名前の読み（全角カタカナ。src/domain/kana.ts） */
  familyNameKana?: string | null | undefined;
  givenNameKana?: string | null | undefined;
};

/** LINE・Google（ルートの :provider{line|google}） */
export const providerSchema = z.enum(["line", "google"]);

/** ログイン方法（Better Auth の listUserAccounts の 1 行） */
export type LinkedAccount = { id: string; providerId: string; accountId: string };

/** メールのコードでのログインを、この環境で使えるか（送信方法が設定済みか） */
export const mailEnabled = (config: AppConfig) => config.mail.transport !== "off";

/** 登録している電話番号。無ければ null */
export const phoneOf = (user: Member) => user.phoneNumber || null;

const hasName = (user: Member) => Boolean(user.familyName && user.givenName);
const hasKana = (user: Member) => Boolean(user.familyNameKana && user.givenNameKana);

/** 姓・名。全角英数などは NFKC でそろえ、制御文字は受け付けない */
export function cleanName(value: unknown): string | null {
  const s = (typeof value === "string" ? value : "").normalize("NFKC").trim().replace(/\s+/g, " ");
  if (!s || s.length > 30 || /[\p{Cc}<>]/u.test(s)) return null;
  return s;
}

/** メールのコードでログインできる状態か（送信が設定済みで、確認済みの実アドレスがある） */
export const canUseEmailLogin = (config: AppConfig, user: Member) =>
  mailEnabled(config) && user.emailVerified && !isPlaceholderEmail(user.email);

/** 登録が必要な項目 */
export function missing(config: AppConfig, user: Member) {
  return {
    name: !hasName(user),
    kana: !hasKana(user),
    email: mailEnabled(config) && !canUseEmailLogin(config, user),
    // 連絡先なので、送信の設定にかかわらず求める
    phone: !phoneOf(user),
  };
}

/** 会員登録（お名前・メールアドレス・電話番号）が済んでいるか */
export const onboarded = (config: AppConfig, user: Member) => {
  const m = missing(config, user);
  return !m.name && !m.kana && !m.email && !m.phone;
};

/** 作ったばかり（24時間以内）の会員情報か。「登録をやめる」で削除してよいのはこの場合だけ */
export const isNewAccount = (user: Member) => Date.now() - new Date(user.createdAt).getTime() < 24 * 3600_000;

/** その会員がほかのログイン方法を残せるか（最後のログイン方法は外せない） */
export function canRemove(config: AppConfig, user: Member, accounts: LinkedAccount[], providerId: string) {
  const enabled = (id: string) => {
    const p = providerSchema.safeParse(id);
    return p.success && config.providers[p.data];
  };
  const others = accounts.filter((a) => a.providerId !== providerId && enabled(a.providerId)).length;
  return others + (canUseEmailLogin(config, user) ? 1 : 0) >= 1;
}

// 単体テストで使う設定と会員。上書きしたい項目だけ渡す
import assert from "node:assert/strict";
import type { AppConfig } from "../src/config.ts";
import type { Member } from "../src/domain/member.ts";
import type { Connect } from "../src/infra/smtp.ts";

/** 本番に近い設定（メールは SES、SMS は送信方法あり、LINE・Google あり） */
export const appConfig = (over: Partial<AppConfig> = {}): AppConfig => ({
  appName: "テスト会員",
  baseUrl: "https://member.example.jp",
  secure: true,
  termsUrl: undefined,
  privacyUrl: undefined,
  mail: { transport: "ses", region: "ap-northeast-1", from: "no-reply@example.jp" },
  sms: { transport: "mailpit", url: "http://localhost:8025" },
  turnstileSiteKey: undefined,
  providers: { line: true, google: true },
  ...over,
});

/** 登録が済んだ会員（お名前・確認済みのメールアドレス・SMS で確認した電話番号） */
export const member = (over: Partial<Member> = {}): Member => ({
  id: "u1",
  name: "山田 太郎",
  email: "taro@example.jp",
  emailVerified: true,
  createdAt: new Date("2026-01-01T00:00:00Z"),
  phoneNumber: "+819011112222",
  phoneNumberVerified: true,
  familyName: "山田",
  givenName: "太郎",
  ...over,
});

/** SMTP 以外の送信方法のテストで、メール送信に渡すソケットの関数（使われたら失敗させる） */
export const unusedConnect: Connect = () => assert.fail("SMTP 以外の送信方法ではソケットを開かない");

/** LINE で登録した会員に割り当てる内部用アドレス */
export const PLACEHOLDER_EMAIL = "line-abc@noemail.invalid";

/** 2026-12-11 09:00（日本時間） */
export const T0 = Date.parse("2026-12-11T00:00:00Z");

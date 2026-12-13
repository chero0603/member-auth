// 単体テストで使う設定と会員。上書きしたい項目だけ渡す
import assert from "node:assert/strict";
import type { AppConfig } from "../src/config.ts";
import { judge, judgeAll, type Limit, type ThrottleRow, type Verdict } from "../src/domain/throttle.ts";
import type { Member } from "../src/domain/member.ts";
import type { Connect } from "../src/infra/smtp.ts";

/** 本番に近い設定（メールは SES、LINE・Google あり） */
export const appConfig = (over: Partial<AppConfig> = {}): AppConfig => ({
  appName: "テスト会員",
  baseUrl: "https://member.example.jp",
  secure: true,
  termsUrl: undefined,
  privacyUrl: undefined,
  supportUrl: undefined,
  mail: { transport: "ses", region: "ap-northeast-1", from: "no-reply@example.jp" },
  turnstileSiteKey: undefined,
  providers: { line: true, google: true },
  ...over,
});

/** 登録が済んだ会員（お名前・確認済みのメールアドレス・電話番号） */
export const member = (over: Partial<Member> = {}): Member => ({
  id: "u1",
  name: "山田 太郎",
  email: "taro@example.jp",
  emailVerified: true,
  createdAt: new Date("2026-01-01T00:00:00Z"),
  phoneNumber: "09011112222",
  familyName: "山田",
  givenName: "太郎",
  familyNameKana: "ヤマダ",
  givenNameKana: "タロウ",
  ...over,
});

/** SMTP 以外の送信方法のテストで、メール送信に渡すソケットの関数（使われたら失敗させる） */
export const unusedConnect: Connect = () => assert.fail("SMTP 以外の送信方法ではソケットを開かない");

/** LINE で登録した会員に割り当てる内部用アドレス */
export const PLACEHOLDER_EMAIL = "line-abc@noemail.invalid";

/** 2026-12-11 09:00（日本時間） */
export const T0 = Date.parse("2026-12-11T00:00:00Z");

/**
 * 回数の記録（src/infra/db/throttle.ts）の代わり。D1 の代わりに Map に持ち、時刻は Date.now（テストで進める）。
 * 制限をまとめて確かめ、どれも制限内なら、どの記録にも 1 回分を足す（最初に送ってから窓の長さがたっていれば数え直す）
 */
export function memoryThrottle() {
  const rows = new Map<string, ThrottleRow>();
  const check = (key: string, limit: Limit) => judge(rows.get(key) ?? null, limit, Date.now());
  return {
    async take(checks: readonly { key: string; limit: Limit }[]): Promise<Verdict> {
      const v = judgeAll(checks.map(({ key, limit }) => check(key, limit)));
      if (!v.ok) return v;
      const now = Date.now();
      for (const { key, limit } of checks) {
        const row = rows.get(key);
        rows.set(
          key,
          !row || now - row.windowStart >= limit.windowSec * 1000
            ? { count: 1, windowStart: now, lastAt: now }
            : { count: row.count + 1, windowStart: row.windowStart, lastAt: now },
        );
      }
      return { ok: true };
    },
    async waitSec(key: string, limit: Limit) {
      const v = check(key, limit);
      return v.ok ? 0 : v.retryAfterSec;
    },
  };
}

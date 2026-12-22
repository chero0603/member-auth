// features と http が使う Hono の型。
// c.env の型には秘密を含まない設定（config）だけを見せ、D1・秘密・Better Auth は、src/app.ts が秘密を閉じ込めた関数（Services）として c.var に入れる。
// 秘密の値と D1 そのものは、型の上だけでなく実行時にも c.env・c.var に入らない。実行時の c.env には、型に出ない
// Services を作る関数も入る（src/app.ts の handle）。
import type { Emit } from "../domain/log.ts";
import type { CountFor } from "../domain/code-outcome.ts";
import type { Context } from "hono";
import type { AppConfig } from "../config.ts";
import type { Mail } from "../domain/mail.ts";
import type { AdminAuth } from "../infra/admin-auth.ts";
import type { Auth } from "../infra/auth.ts";
import type { IconStore } from "../infra/icons.ts";
import type { StaffAuth } from "../infra/staff-auth.ts";
import type { Store } from "../infra/store.ts";
import type { SealedCookies } from "./cookies.ts";

export type Session = NonNullable<Awaited<ReturnType<Auth["api"]["getSession"]>>>;

/** 秘密と D1 を閉じ込めた関数。src/app.ts がリクエストごとに作る */
export type Services = {
  /** Better Auth の API とリクエストの処理（options は src/infra/auth.ts の外に出さない） */
  auth: Auth;
  /** サービス管理者の認証。会員とはテーブルも Cookie も別（src/infra/admin-auth.ts） */
  adminAuth: AdminAuth;
  /** 事業者スタッフの認証。会員・サービス管理者とはテーブルも Cookie も別（src/infra/staff-auth.ts） */
  staffAuth: StaffAuth;
  /** D1 の読み書き（src/infra/store.ts） */
  store: Store;
  /** 通知メールを送信待ちに保存して、バックグラウンドで送る */
  queueMail: (mail: Mail) => Promise<void>;
  /** 送信待ちのメールを、バックグラウンドで送る（操作と同じトランザクションで送信待ちに入れたとき） */
  sendQueuedMails: () => void;
  /** アイコンの画像の変換と、R2 の読み書き（src/infra/icons.ts） */
  icons: IconStore;
  /** 暗号化した Cookie の読み書き（鍵は中に閉じ込めてある） */
  cookies: SealedCookies;
  /** Turnstile（ボット対策）の確認。秘密鍵が無ければ常に通す */
  verifyTurnstile: (token: string) => Promise<boolean>;
  sendMail: (mail: Mail) => Promise<void>;
  /** 確認コードの送信と照合の結果を、誰のコードか（会員・管理者・スタッフ）ごとに匿名で数える（src/infra/security-metrics.ts） */
  countFor: CountFor;
};

type Vars = Services & { emit: Emit; csp: string; session: Session | null | undefined };

export type AppEnv = { Bindings: { config: AppConfig }; Variables: Vars };
export type C = Context<AppEnv>;

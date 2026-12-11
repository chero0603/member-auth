// features と http が使う Hono の型。
// Bindings には秘密を含まない設定だけを持たせる。D1・秘密・Better Auth は、src/app.ts が秘密を閉じ込めた関数として c.var に入れる。
// そのため features からは、秘密の値と D1 は型の上で見えない。
import type { Context } from "hono";
import type { AppConfig } from "../config.ts";
import type { Mail } from "../domain/mail.ts";
import type { Auth } from "../infra/auth.ts";
import type { Store } from "../infra/store.ts";
import type { SignedCookies } from "./cookies.ts";

export type Session = NonNullable<Awaited<ReturnType<Auth["api"]["getSession"]>>>;

type Vars = {
  /** Better Auth の API。options（秘密を含む）には触れさせない */
  auth: Pick<Auth, "api" | "handler">;
  /** D1 の読み書き（src/infra/store.ts） */
  store: Store;
  /** 署名付き Cookie の読み書き（鍵は中に閉じ込めてある） */
  cookies: SignedCookies;
  /** Turnstile（ボット対策）の確認。秘密鍵が無ければ常に通す */
  verifyTurnstile: (token: string) => Promise<boolean>;
  sendMail: (mail: Mail) => Promise<void>;
  csp: string;
  session: Session | null | undefined;
};

export type AppEnv = { Bindings: { config: AppConfig }; Variables: Vars };
export type C = Context<AppEnv>;

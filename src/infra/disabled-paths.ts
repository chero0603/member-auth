import { admin } from "better-auth/plugins/admin";
import { SIGNUP_COMPLETE_PATH } from "./signup-completion.ts";

/** 画面（Hono 側）から呼ぶだけにして、/api/auth/* では直接受け付けない API */
export const DISABLED_PATHS = [
  "/email-otp/send-verification-otp",
  "/sign-in/email-otp",
  "/email-otp/request-email-change",
  "/email-otp/change-email",
  "/email-otp/verify-email",
  "/email-otp/check-verification-otp",
  "/email-otp/request-password-reset",
  "/forget-password/email-otp",
  "/email-otp/reset-password",
  "/update-user",
  "/change-email",
  // 新規登録の完了（SERVER_ONLY でも受け付けないが、念のため閉じる）
  SIGNUP_COMPLETE_PATH,
  // admin プラグインは会員の利用停止（ログインを止める）にだけ使う。停止・再開はサービス管理者の画面から行うので、API はすべて閉じる
  ...Object.values(admin().endpoints).map((e) => e.path),
];

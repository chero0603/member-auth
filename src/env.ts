export interface Env {
  DB: D1Database;
  APP_NAME: string;
  BASE_URL: string;
  BETTER_AUTH_SECRET: string;
  LINE_CHANNEL_ID?: string;
  LINE_CHANNEL_SECRET?: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  /** "ses" | "smtp" | "mailpit" | "console" | ""（空ならメール機能なし。解釈は src/config.ts） */
  MAIL_TRANSPORT?: string;
  MAIL_FROM?: string;
  /** "mailpit" | "console" | ""（空なら SMS 機能なし。本番の送信サービスは未定。src/config.ts・src/infra/sms.ts） */
  SMS_TRANSPORT?: string;
  /** MAIL_TRANSPORT=mailpit / SMS_TRANSPORT=mailpit のときの送り先（既定 http://localhost:8025） */
  MAILPIT_URL?: string;
  SES_REGION?: string;
  SES_ACCESS_KEY_ID?: string;
  SES_SECRET_ACCESS_KEY?: string;
  /** MAIL_TRANSPORT=smtp のときの送り先（レンタルサーバーなど）。ポートは 465（TLS）か 587（STARTTLS） */
  SMTP_HOST?: string;
  SMTP_PORT?: string;
  SMTP_USER?: string;
  SMTP_PASSWORD?: string;
  TURNSTILE_SITE_KEY?: string;
  /** ログイン画面に表示する利用規約・プライバシーポリシーの URL（空なら表示しない） */
  TERMS_URL?: string;
  PRIVACY_URL?: string;
  TURNSTILE_SECRET_KEY?: string;
}

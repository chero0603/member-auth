// メール送信。MAIL_TRANSPORT=ses は Amazon SES（API v2）。開発用に mailpit（ローカルの受信箱へ送る）と
// console（ログに出すだけ。BASE_URL が localhost か LAN 内のアドレスのときだけ）がある
import { AwsClient } from "aws4fetch";
import type { Env } from "./env.ts";
import { isDevUrl } from "./dev-origin.ts";

export type Mail = { to: string; subject: string; text: string };

const isLocal = (env: Env) => isDevUrl(env.BASE_URL);

export function mailEnabled(env: Env): boolean {
  if (env.MAIL_TRANSPORT === "console") return isLocal(env);
  // Mailpit は手元の PC でしか届かないので、本番で選んでも外へは送られない
  if (env.MAIL_TRANSPORT === "mailpit") return true;
  if (env.MAIL_TRANSPORT === "ses") {
    return Boolean(env.MAIL_FROM && env.SES_REGION && env.SES_ACCESS_KEY_ID && env.SES_SECRET_ACCESS_KEY);
  }
  return false;
}

/** 内部用アドレス（LINE で登録し、メールアドレスをまだ登録していない会員）か */
export const isPlaceholderEmail = (email: string) => email.endsWith("@noemail.invalid");

export async function sendMail(env: Env, mail: Mail): Promise<void> {
  if (!mailEnabled(env)) throw new Error("メール送信が設定されていません");
  if (env.MAIL_TRANSPORT === "console") {
    console.log(`[mail] to=${mail.to}\n[mail] subject=${mail.subject}\n${mail.text}`);
    return;
  }
  if (env.MAIL_TRANSPORT === "mailpit") {
    // Mailpit の送信 API（POST /api/v1/send）。compose.yaml で起動する
    const base = (env.MAILPIT_URL || "http://localhost:8025").replace(/\/+$/, "");
    const res = await fetch(`${base}/api/v1/send`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        From: { Name: env.APP_NAME, Email: env.MAIL_FROM || "no-reply@localhost" },
        To: [{ Email: mail.to }],
        Subject: mail.subject,
        Text: mail.text,
      }),
    });
    if (!res.ok) throw new Error(`Mailpit への送信に失敗しました（${res.status}）: ${await res.text()}`);
    return;
  }
  const aws = new AwsClient({
    accessKeyId: env.SES_ACCESS_KEY_ID!,
    secretAccessKey: env.SES_SECRET_ACCESS_KEY!,
    region: env.SES_REGION!,
    service: "ses",
  });
  const res = await aws.fetch(`https://email.${env.SES_REGION}.amazonaws.com/v2/email/outbound-emails`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      FromEmailAddress: env.MAIL_FROM,
      Destination: { ToAddresses: [mail.to] },
      Content: {
        Simple: {
          Subject: { Data: mail.subject, Charset: "UTF-8" },
          Body: { Text: { Data: mail.text, Charset: "UTF-8" } },
        },
      },
    }),
  });
  if (!res.ok) throw new Error(`SES の送信に失敗しました: ${res.status} ${await res.text()}`);
}

const FOOTER = (app: string) =>
  `\n\n――\n${app}\n${app}からのメールにリンクは入っていません。リンク付きのメールは開かずに削除してください。`;

export function otpMail(env: Env, to: string, otp: string, type: string): Mail {
  const app = env.APP_NAME;
  if (type === "change-email") {
    return {
      to,
      subject: `【${app}】確認コード ${otp}`,
      text: `メールアドレスの登録・変更の確認コードは ${otp} です。\n5分以内に画面に入力してください。\n心当たりがない場合は、このメールを削除してください。${FOOTER(app)}`,
    };
  }
  return {
    to,
    subject: `【${app}】ログインコード ${otp}`,
    text: `ログインコードは ${otp} です。\n5分以内に画面に入力してください。\nこのコードを他人に教えないでください。当社から電話やメッセージでコードを尋ねることはありません。\n心当たりがない場合は、このメールを削除してください。${FOOTER(app)}`,
  };
}

export function newDeviceMail(env: Env, to: string, when: string, label: string, region: string | null): Mail {
  const app = env.APP_NAME;
  return {
    to,
    subject: `【${app}】新しい端末またはブラウザからログインがありました`,
    text:
      `次の端末またはブラウザから、${app}へのログインがありました。\n\n` +
      `日時：${when}（日本時間）\n端末：${label}\n` +
      (region ? `地域：${region}付近（おおよその位置です）\n` : "") +
      `\nご自身のログインであれば、対応は不要です。\n` +
      `心当たりがない場合は、ブックマークか検索から${app}を開き、マイページの「ほかの端末をログアウト」を押してください。あわせて、LINE・Googleのパスワードも変更してください。` +
      FOOTER(app),
  };
}

/** 電話番号を登録・変更したときの通知（乗っ取りで番号を差し替えられたときに気づけるようにする） */
export function phoneChangedMail(env: Env, to: string, when: string, masked: string, first: boolean): Mail {
  const app = env.APP_NAME;
  return {
    to,
    subject: `【${app}】電話番号を${first ? "登録" : "変更"}しました`,
    text:
      `${app}の会員情報の電話番号を${first ? "登録" : "変更"}しました。\n\n` +
      `日時：${when}（日本時間）\n電話番号：${masked}\n\n` +
      `ご自身の操作であれば、対応は不要です。\n` +
      `心当たりがない場合は、ブックマークか検索から${app}を開いてログインし、マイページで電話番号を変更して「ほかの端末をログアウト」を押してください。` +
      FOOTER(app),
  };
}

/** 登録していた電話番号を、別の会員が SMS で確認して登録したときの通知（解約後の番号の再割り当てを想定） */
export function phoneReleasedMail(env: Env, to: string, when: string, masked: string): Mail {
  const app = env.APP_NAME;
  return {
    to,
    subject: `【${app}】登録していた電話番号を解除しました`,
    text:
      `${app}に登録していた電話番号（${masked}）を、別の方が SMS で確認して登録したため、お客さまの会員情報から解除しました。\n\n` +
      `日時：${when}（日本時間）\n\n` +
      `電話番号を変更・解約した場合などに起こります。次回ログインしたときに、今お使いの電話番号を登録してください。\n` +
      `心当たりがない場合は、ブックマークか検索から${app}を開いてログインし、電話番号を登録し直してください。` +
      FOOTER(app),
  };
}

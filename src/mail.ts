// メール送信。送信方法は src/config.ts の MailSettings（ses・mailpit・console・off）で決まる
import { AwsClient } from "aws4fetch";
import type { AppConfig, Secrets } from "./config.ts";

export type Mail = { to: string; subject: string; text: string };

export const mailEnabled = (config: AppConfig) => config.mail.transport !== "off";

/** 内部用アドレス（LINE で登録し、メールアドレスをまだ登録していない会員）か */
export const isPlaceholderEmail = (email: string) => email.endsWith("@noemail.invalid");

export async function sendMail(config: AppConfig, secrets: Secrets, mail: Mail): Promise<void> {
  const settings = config.mail;
  switch (settings.transport) {
    case "off":
      throw new Error("メール送信が設定されていません");
    case "console":
      console.log(`[mail] to=${mail.to}\n[mail] subject=${mail.subject}\n${mail.text}`);
      return;
    case "mailpit": {
      // Mailpit の送信 API（POST /api/v1/send）。compose.yaml で起動する
      const res = await fetch(`${settings.url}/api/v1/send`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          From: { Name: config.appName, Email: settings.from },
          To: [{ Email: mail.to }],
          Subject: mail.subject,
          Text: mail.text,
        }),
      });
      if (!res.ok) throw new Error(`Mailpit への送信に失敗しました（${res.status}）: ${await res.text()}`);
      return;
    }
    case "ses": {
      // 鍵がそろわなければ ses にならない（src/config.ts）。型の上では別の値なのでここでも確かめる
      if (!secrets.ses) throw new Error("メール送信が設定されていません");
      const aws = new AwsClient({ ...secrets.ses, region: settings.region, service: "ses" });
      const res = await aws.fetch(`https://email.${settings.region}.amazonaws.com/v2/email/outbound-emails`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          FromEmailAddress: settings.from,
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
      return;
    }
  }
}

const FOOTER = (app: string) =>
  `\n\n――\n${app}\n${app}からのメールにリンクは入っていません。リンク付きのメールは開かずに削除してください。`;

export function otpMail(config: AppConfig, to: string, otp: string, type: string): Mail {
  const app = config.appName;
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

export function newDeviceMail(config: AppConfig, to: string, when: string, label: string, region: string | null): Mail {
  const app = config.appName;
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
export function phoneChangedMail(config: AppConfig, to: string, when: string, masked: string, first: boolean): Mail {
  const app = config.appName;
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
export function phoneReleasedMail(config: AppConfig, to: string, when: string, masked: string): Mail {
  const app = config.appName;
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

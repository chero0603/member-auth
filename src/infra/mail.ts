// メール送信（文面は src/domain/mail.ts）。送信方法は src/config.ts の MailSettings（ses・mailpit・console・off）で決まる
import { AwsClient } from "aws4fetch";
import type { AppConfig, Secrets } from "../config.ts";
import type { Mail } from "../domain/mail.ts";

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

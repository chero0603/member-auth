// メール送信（文面は src/domain/mail.ts）。送信方法は src/config.ts の MailSettings（ses・mailpit・console・off）で決まる
import { AwsClient } from "aws4fetch";
import { z } from "zod";
import type { AppConfig, Secrets } from "../config.ts";
import type { Mail } from "../domain/mail.ts";
import { SEND_TIMEOUT_MS } from "./send-timeout.ts";

// aws4fetch は既定で 429・5xx を 10 回まで送り直し、送り直す前の待ち（最後は最大 25 秒ほど）は signal で止まらない。
// 送り直しを 2 回まで（待ちは合わせて 0.15 秒まで）にし、送信全体は SEND_TIMEOUT_MS で打ち切る
const SES_RETRIES = 2;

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
        signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
      });
      if (!res.ok) throw new Error(`Mailpit への送信に失敗しました（${res.status}）: ${await res.text()}`);
      return;
    }
    case "ses": {
      // 鍵がそろわなければ ses にならない（src/config.ts）。型の上では別の値なのでここでも確かめる
      if (!secrets.ses) throw new Error("メール送信が設定されていません");
      const aws = new AwsClient({ ...secrets.ses, region: settings.region, service: "ses", retries: SES_RETRIES });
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
        // 送り直しのどの回にも同じ signal を渡すので、送り直しを含めた全体の上限になる
        signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
      });
      if (!res.ok) throw new Error(`SES の送信に失敗しました（${res.status} ${await sesErrorType(res)}）`);
      return;
    }
  }
}

// SES の誤りの応答の本文。エラーの種類は code か __type に入ることがある（文字列でなければ、無いものとして扱う）
const sesErrorBody = z.object({
  code: z.string().optional().catch(undefined),
  __type: z.string().optional().catch(undefined),
});

/**
 * SES の誤りの応答から、エラーの種類（MessageRejected など）だけを取り出す。本文の message には宛先のメールアドレスが
 * 入りうるので（サンドボックスで未確認の宛先に送ったときなど）、ログに出る誤りの文には使わない。
 * 種類は X-Amzn-Errortype ヘッダー（空なら無いものとして扱う）、本文の code、__type の順に探す。ヘッダーが複数あれば
 * （カンマでつながる）先頭を使う。
 * 「名前空間#種類:URL」の形のこともあるので、: より前の、# より後ろを取る
 * （AWS の restJson1: https://smithy.io/2.0/aws/protocols/aws-restjson1-protocol.html）
 */
async function sesErrorType(res: Response): Promise<string> {
  const body = sesErrorBody.safeParse(await res.json().catch(() => null));
  const raw =
    res.headers.get("x-amzn-errortype")?.split(",", 1)[0]?.trim() ||
    (body.success ? (body.data.code ?? body.data.__type) : undefined);
  const beforeColon = raw?.split(":", 1)[0] ?? "";
  const name = beforeColon.slice(beforeColon.indexOf("#") + 1);
  return /^[A-Za-z0-9]+$/.test(name) ? name : "種類は不明";
}

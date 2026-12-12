// SMS の送信。本番の送信サービスはまだ決めていないため、開発用の送り先だけを持つ。
//   mailpit = 手元の受信箱（http://localhost:8025）に「SMS」として届ける
//   console = 送らずにログへ出す（BASE_URL が localhost のときだけ。src/config.ts）
//   空      = SMS 機能を止める（電話番号の登録・電話番号でのログインを出さない）
// 本番の送信サービスを決めたら、src/config.ts の SmsSettings に種類を足し、sendSms に分岐を足す。
import type { AppConfig } from "../config.ts";
import { formatPhone } from "../domain/phone.ts";
import { SEND_TIMEOUT_MS } from "./send-timeout.ts";

type Sms = { to: string; text: string };

export async function sendSms(config: AppConfig, sms: Sms): Promise<void> {
  const settings = config.sms;
  switch (settings.transport) {
    case "off":
      throw new Error("SMS の送信が設定されていません");
    case "console":
      console.log(`[sms] to=${sms.to}\n${sms.text}\n[sms] end`);
      return;
    case "mailpit": {
      // Mailpit の送信 API に、宛先を電話番号にしたメールとして送る（件名に本文をそのまま入れ、一覧で読めるようにする）
      const res = await fetch(`${settings.url}/api/v1/send`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          From: { Name: `SMS（${config.appName}）`, Email: "sms@localhost" },
          To: [{ Name: formatPhone(sms.to), Email: `${sms.to.slice(1)}@sms.localhost` }],
          Subject: `[SMS] ${sms.text.split("\n")[0]}`,
          Text: sms.text,
        }),
        signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
      });
      if (!res.ok) throw new Error(`Mailpit への送信に失敗しました（${res.status}）: ${await res.text()}`);
      return;
    }
  }
}

/**
 * 確認コードの SMS。最後の行（@ホスト名 #コード）は、iPhone・Android がこのサイトの
 * 入力欄にだけコードを自動入力するための書式（ドメインに結び付いたワンタイムコード）。
 */
export function otpSms(config: AppConfig, to: string, code: string): Sms {
  const host = new URL(config.baseUrl).hostname;
  return {
    to,
    text: `【${config.appName}】確認コード ${code}\n5分以内に入力してください。このコードを他人に教えないでください。\n\n@${host} #${code}`,
  };
}

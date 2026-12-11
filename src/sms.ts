// SMS の送信。本番の送信サービスはまだ決めていないため、開発用の送り先だけを持つ。
//   mailpit = 手元の受信箱（http://localhost:8025）に「SMS」として届ける
//   console = 送らずにログへ出す（BASE_URL が localhost か LAN 内のアドレスのときだけ）
//   空      = SMS 機能を止める（電話番号の登録・電話番号でのログインを出さない）
// 本番の送信サービスを決めたら、sendSms に分岐を足し、smsEnabled で有効にする。
import type { Env } from "./env.ts";
import { isDevUrl } from "./dev-origin.ts";
import { formatPhone } from "./phone.ts";

export type Sms = { to: string; text: string };

export function smsEnabled(env: Env): boolean {
  if (env.SMS_TRANSPORT === "console") return isDevUrl(env.BASE_URL);
  // Mailpit は手元の PC でしか届かないので、本番で選んでも外へは送られない
  if (env.SMS_TRANSPORT === "mailpit") return true;
  return false;
}

export async function sendSms(env: Env, sms: Sms): Promise<void> {
  if (!smsEnabled(env)) throw new Error("SMS の送信が設定されていません");
  if (env.SMS_TRANSPORT === "console") {
    console.log(`[sms] to=${sms.to}\n${sms.text}\n[sms] end`);
    return;
  }
  // Mailpit の送信 API に、宛先を電話番号にしたメールとして送る（件名に本文をそのまま入れ、一覧で読めるようにする）
  const base = (env.MAILPIT_URL || "http://localhost:8025").replace(/\/+$/, "");
  const res = await fetch(`${base}/api/v1/send`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      From: { Name: `SMS（${env.APP_NAME}）`, Email: "sms@localhost" },
      To: [{ Name: formatPhone(sms.to), Email: `${sms.to.slice(1)}@sms.localhost` }],
      Subject: `[SMS] ${sms.text.split("\n")[0]}`,
      Text: sms.text,
    }),
  });
  if (!res.ok) throw new Error(`Mailpit への送信に失敗しました（${res.status}）: ${await res.text()}`);
}

/**
 * 確認コードの SMS。最後の行（@ホスト名 #コード）は、iPhone・Android がこのサイトの
 * 入力欄にだけコードを自動入力するための書式（ドメインに結び付いたワンタイムコード）。
 */
export function otpSms(env: Env, to: string, code: string): Sms {
  const host = new URL(env.BASE_URL).hostname;
  return {
    to,
    text: `【${env.APP_NAME}】確認コード ${code}\n5分以内に入力してください。このコードを他人に教えないでください。\n\n@${host} #${code}`,
  };
}

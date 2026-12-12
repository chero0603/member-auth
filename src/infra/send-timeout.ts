// 確認コードのメール・SMS の送信にかける時間の上限（ミリ秒。src/infra/mail.ts の sendCodeMail・src/infra/sms.ts）。
// 確認コードを送る画面は送信の終わりを待つので（src/infra/auth.ts の sendCode）、送り先が応答しないときや、
// 送り直しが続くときも、この時間で打ち切って「コードを送れませんでした」と出す。画面が待たない通知メールにはかけない
export const SEND_TIMEOUT_MS = 5000;

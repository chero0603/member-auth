// メールの文面（送信は src/infra/mail.ts）
import type { AppConfig } from "../config.ts";

export type Mail = { to: string; subject: string; text: string };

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

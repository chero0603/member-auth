// メールの文面（送信は src/infra/mail.ts）
import type { AppConfig } from "../config.ts";
import { otherLoginsPhrase } from "./member.ts";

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

/**
 * 新規登録で入力したメールアドレスが、ほかの会員のものだったときのお知らせ（確認コードの代わりに送る）。
 * 画面では会員かどうかを知らせないので、そのアドレスの持ち主にだけ、ログインしてから追加する方法を伝える
 */
export function signUpTakenMail(config: AppConfig, to: string, provider: "LINE" | "Google"): Mail {
  const app = config.appName;
  return {
    to,
    subject: `【${app}】会員登録についてのお知らせ`,
    text:
      `${app}の会員登録で、このメールアドレスが入力されました。\n\n` +
      `このメールアドレスは会員登録済みです。メールアドレスでログインしてから、マイページで ${provider} を追加してください。\n` +
      `お心当たりが無い場合は、このメールは破棄してください。` +
      FOOTER(app),
  };
}

/**
 * メールアドレスを変えたときの、前のアドレスへの通知（乗っ取りで変えられたときに気づけるようにする）。リンクは入れず、
 * お問い合わせ先が設定されているときだけ、お問い合わせを案内する（お問い合わせ先はログイン画面の案内のページに出す）
 */
export function emailChangedMail(config: AppConfig, to: string, when: string, maskedNew: string): Mail {
  const app = config.appName;
  const next = config.supportUrl
    ? `ほかのログイン方法が無い場合は、そのページからお問い合わせください。`
    : `${otherLoginsPhrase(config)}でログインできれば、マイページでメールアドレスを戻せます。`;
  return {
    to,
    subject: `【${app}】メールアドレスを変更しました`,
    text:
      `${app}の会員情報のメールアドレスを変更しました。このアドレスには、今後はお知らせが届きません。\n\n` +
      `日時：${when}（日本時間）\n新しいメールアドレス：${maskedNew}\n\n` +
      `ご自身の操作であれば、対応は不要です。\n` +
      `心当たりがない場合は、ブックマークか検索から${app}を開き、ログイン画面の「メールアドレスが使えなくなった方」をご覧ください。${next}` +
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

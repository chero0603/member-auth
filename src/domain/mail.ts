// メールの文面（送信は src/infra/mail.ts）
import type { AppConfig } from "../config.ts";
import { ADMIN_INVITE_DAYS } from "./admin.ts";
import { TENANT_INVITE_DAYS, TENANT_ROLES, type TenantRole } from "./tenant.ts";
import { otherLoginsPhrase } from "./member.ts";

export type Mail = { to: string; subject: string; text: string };
export type MemberChange =
  | "お名前"
  | "お客様情報"
  | "公開プロフィール"
  | "メールアドレス"
  | "電話番号"
  | "ログイン方法"
  | "パスキー";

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
    subject: `【${app}】認証コード ${otp}`,
    text: `認証コードは ${otp} です。\n5分以内に画面に入力してください。\nこのコードを他人に教えないでください。当社から電話やメッセージでコードを尋ねることはありません。\n心当たりがない場合は、このメールを削除してください。${FOOTER(app)}`,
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

/** 会員登録が完了したときの通知 */
export function accountRegisteredMail(config: AppConfig, to: string, when: string): Mail {
  const app = config.appName;
  return {
    to,
    subject: `【${app}】会員登録が完了しました`,
    text:
      `${app}の会員登録が完了しました。\n\n` +
      `日時：${when}（日本時間）\n\n` +
      `ご自身の操作であれば、対応は不要です。\n` +
      `心当たりがない場合は、ブックマークか検索から${app}を開き、ログイン画面の案内に従ってお問い合わせください。` +
      FOOTER(app),
  };
}

/** 会員情報を変更したときの通知。値そのものはメールに含めない */
export function memberChangedMail(config: AppConfig, to: string, when: string, change: MemberChange): Mail {
  const app = config.appName;
  return {
    to,
    subject: `【${app}】会員情報を変更しました`,
    text:
      `${app}の会員情報の「${change}」を変更しました。\n\n` +
      `日時：${when}（日本時間）\n\n` +
      `ご自身の操作であれば、対応は不要です。\n` +
      `心当たりがない場合は、ブックマークか検索から${app}を開いてログインし、「ほかの端末をログアウト」してください。` +
      FOOTER(app),
  };
}

/** 退会が完了したときの通知 */
export function accountDeletedMail(config: AppConfig, to: string, when: string): Mail {
  const app = config.appName;
  return {
    to,
    subject: `【${app}】退会が完了しました`,
    text:
      `${app}の退会が完了しました。\n\n` +
      `日時：${when}（日本時間）\n\n` +
      `ご自身の操作であれば、対応は不要です。\n` +
      `心当たりがない場合は、${config.supportUrl ? "お問い合わせ先へご連絡ください。" : "運営へお問い合わせください。"}` +
      FOOTER(app),
  };
}

const SUPPORT_CHANGES = {
  email: {
    subject: "運営がメールアドレスを変更しました",
    text: "会員情報のメールアドレスを、お問い合わせを受けて運営が変更しました。ログイン中の端末は、すべてログアウトしました。",
    next: "今後は、新しいメールアドレスでログインしてください。",
  },
  phone: {
    subject: "運営が電話番号の登録を外しました",
    text: "会員情報の電話番号の登録を、お問い合わせを受けて運営が外しました。",
    next: "次にログインしたときに、お使いの携帯電話番号を入力してください。",
  },
  // 停止の理由は、運営の記録にだけ残し、メールには入れない（docs/rules.md「会員の利用停止」）
  suspend: {
    subject: "会員情報の利用を停止しました",
    text: "会員情報の利用を、運営が停止しました。ログイン中の端末は、すべてログアウトしました。",
    next: "停止中は、どの方法でもログインできません。ログインしようとすると、お問い合わせ先をご案内します。",
  },
  resume: {
    subject: "会員情報の利用を再開しました",
    text: "会員情報の利用を、運営が再開しました。",
    next: "これまでと同じ方法で、ログインしてご利用ください。",
  },
} as const;

/**
 * 運営が会員情報を直したときの通知。メールアドレスは前と新しいアドレスの両方に、電話番号の解除と利用の停止・再開は
 * 確認済みのアドレスに送る
 */
export function supportChangedMail(
  config: AppConfig,
  to: string,
  when: string,
  change: keyof typeof SUPPORT_CHANGES,
): Mail {
  const app = config.appName;
  const m = SUPPORT_CHANGES[change];
  return {
    to,
    subject: `【${app}】${m.subject}`,
    text:
      `${app}の${m.text}\n\n` +
      `日時：${when}（日本時間）\n\n` +
      `${m.next}\n` +
      `心当たりがない場合は、ブックマークか検索から${app}を開き、ログイン画面の案内に従ってお問い合わせください。` +
      FOOTER(app),
  };
}

/** サービス管理者への招待。リンクは入れず、管理画面のアドレスは招待した人から伝えてもらう */
export function adminInviteMail(config: AppConfig, to: string): Mail {
  const app = config.appName;
  return {
    to,
    subject: `【${app}】管理者への招待`,
    text:
      `${app}の管理者に招待されました。\n\n` +
      `${ADMIN_INVITE_DAYS}日以内に、招待した管理者から伝えられた管理画面のアドレスを開き、「はじめて使う方」にこのメールアドレスを入力してください。\n` +
      `心当たりがない場合は、このメールを削除してください。` +
      FOOTER(app),
  };
}

/**
 * 事業者のスタッフ（代表者はサービス管理者から、ほかは事業者の代表者・管理者から）への招待。
 * リンクは入れず、事業者の画面のアドレスは招待した人から伝えてもらう
 */
export function tenantInviteMail(config: AppConfig, to: string, tenantName: string, role: TenantRole): Mail {
  const app = config.appName;
  const roleName = TENANT_ROLES[role];
  return {
    to,
    subject: `【${app}】事業者の${roleName}への招待`,
    text:
      `${app}で、「${tenantName}」の${roleName}に招待されました。\n\n` +
      `${TENANT_INVITE_DAYS}日以内に、招待した方から伝えられた事業者の画面のアドレスを開き、このメールアドレスに届く認証コードでログインして「参加する」を押してください。\n` +
      `心当たりがない場合は、このメールを削除してください。` +
      FOOTER(app),
  };
}

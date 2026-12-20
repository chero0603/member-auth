import assert from "node:assert/strict";
import { decision as test } from "./decision.ts";
import {
  adminInviteMail,
  supportChangedMail,
  tenantInviteMail,
  emailChangedMail,
  type Mail,
  newDeviceMail,
  otpMail,
  accountDeletedMail,
  accountRegisteredMail,
  memberChangedMail,
  signUpTakenMail,
} from "../src/domain/mail.ts";
import { appConfig } from "./helpers.ts";

const config = appConfig({ appName: "テスト会員", baseUrl: "https://member.example.jp" });
const WHEN = "2026年12月11日 09:00";

test("認証コードのメール: 件名と本文にコードと有効期限を書き、コードを他人に教えないよう注意する", () => {
  const m = otpMail(config, "taro@example.jp", "123456", "sign-in");
  assert.ok(m);
  assert.equal(m.to, "taro@example.jp");
  assert.equal(m.subject, "【テスト会員】認証コード 123456");
  assert.match(m.text, /認証コードは 123456 です/);
  assert.match(m.text, /5分以内/);
  assert.match(m.text, /他人に教えないでください/);
});

test("メールアドレスの登録・変更のコードは、通常の認証コードと文面を分ける", () => {
  const m = otpMail(config, "new@example.jp", "654321", "change-email");
  assert.ok(m);
  assert.equal(m.subject, "【テスト会員】確認コード 654321");
  assert.match(m.text, /メールアドレスの登録・変更の確認コードは 654321 です/);
});

test("新しい端末の通知: 日時と端末を書き、地域が分かるときだけ地域も書く", () => {
  const withRegion = newDeviceMail(config, "taro@example.jp", WHEN, "iPhone・Safari", "東京都");
  assert.ok(withRegion);
  assert.equal(withRegion.subject, "【テスト会員】新しい端末またはブラウザからログインがありました");
  assert.match(withRegion.text, new RegExp(`日時：${WHEN}（日本時間）`));
  assert.match(withRegion.text, /端末：iPhone・Safari/);
  assert.match(withRegion.text, /地域：東京都付近/);
  assert.match(withRegion.text, /ほかの端末をログアウト/);
  assert.doesNotMatch(newDeviceMail(config, "taro@example.jp", WHEN, "iPhone・Safari", null)?.text, /地域：/);
});

test("会員登録・会員情報変更・退会の完了通知には、日時と不審なときの対処を書き、個人情報を含めない", () => {
  const registered = accountRegisteredMail(config, "taro@example.jp", WHEN);
  const changed = memberChangedMail(config, "taro@example.jp", WHEN, "電話番号");
  const deleted = accountDeletedMail(config, "taro@example.jp", WHEN);

  assert.ok(registered);
  assert.ok(changed);
  assert.ok(deleted);
  assert.equal(registered.subject, "【テスト会員】会員登録が完了しました");
  assert.equal(changed.subject, "【テスト会員】会員情報を変更しました");
  assert.equal(deleted.subject, "【テスト会員】退会が完了しました");
  assert.match(registered.text, /テスト会員の会員登録が完了しました。/);
  assert.match(changed.text, /テスト会員の会員情報の「電話番号」を変更しました。/);
  assert.match(deleted.text, /テスト会員の退会が完了しました。/);
  for (const mail of [registered, changed, deleted]) {
    assert.equal(mail.to, "taro@example.jp");
    assert.match(mail.text, new RegExp(`日時：${WHEN}（日本時間）`));
    assert.match(mail.text, /心当たりがない場合/);
    assert.doesNotMatch(mail.text, /taro@example\.jp|090\d{8}|https?:\/\/|mailto:/);
    assert.match(mail.text, /テスト会員からのメールにリンクは入っていません/);
  }
  for (const mail of [registered, changed, deleted]) {
    assert.match(mail.text, /ご自身の操作であれば、対応は不要です。/);
  }
  assert.match(registered.text, /ログイン画面の案内に従ってお問い合わせください。/);
  assert.match(changed.text, /ほかの端末をログアウト/);
  assert.match(deleted.text, /運営へお問い合わせください。/);
  const deletedWithSupport = accountDeletedMail(
    appConfig({ ...config, supportUrl: "https://example.jp/support" }),
    "taro@example.jp",
    WHEN,
  );
  assert.ok(deletedWithSupport);
  assert.match(deletedWithSupport.text, /お問い合わせ先へご連絡ください。/);
  assert.doesNotMatch(deletedWithSupport.text, /example\.jp\/support/);
});

test("会員登録のお知らせ: 新規登録で入力したアドレスが会員のものなら、コードの代わりに、ログインしてから追加するよう案内する", () => {
  const m = signUpTakenMail(config, "taro@example.jp", "LINE");
  assert.ok(m);
  assert.equal(m.to, "taro@example.jp");
  assert.equal(m.subject, "【テスト会員】会員登録についてのお知らせ");
  assert.doesNotMatch(m.text, /\d{6}/, "コードは書かない");
  assert.match(signUpTakenMail(config, "taro@example.jp", "Google")?.text, /マイページで Google を追加/);
});

test("メールアドレスの変更の通知（前のアドレスへ）: 変えた日時と、伏せた新しいアドレスと、心当たりが無いときの案内を書く", () => {
  const m = emailChangedMail(config, "taro@example.jp", WHEN, "ne*@example.jp");
  assert.ok(m);
  assert.equal(m.to, "taro@example.jp");
  assert.equal(m.subject, "【テスト会員】メールアドレスを変更しました");
  // お問い合わせ先が設定されていないときは、お問い合わせを案内せず、ほかのログイン方法で戻せることを書く
  assert.doesNotMatch(m.text, /お問い合わせ/);
  const emailOnly = emailChangedMail(
    appConfig({ ...config, providers: { line: false, google: false } }),
    "taro@example.jp",
    WHEN,
    "ne*@example.jp",
  );
  assert.ok(emailOnly);
  assert.match(emailOnly.text, /顔・指紋でログインできれば/, "設定していないログイン方法は書かない");
  assert.doesNotMatch(emailOnly.text, /LINE|Google/);
  const withSupport = emailChangedMail(
    appConfig({ ...config, supportUrl: "https://example.jp/support" }),
    "taro@example.jp",
    WHEN,
    "ne*@example.jp",
  );
  assert.ok(withSupport);
  assert.match(withSupport.text, /お問い合わせください/);
  assert.doesNotMatch(withSupport.text, /example\.jp\/support/, "お問い合わせ先の URL は書かない（リンクを入れない）");
});

test("どのメールにもリンクを入れず、リンク付きのメールは偽物だと案内する", () => {
  const mails: Mail[] = [
    otpMail(config, "taro@example.jp", "123456", "sign-in"),
    otpMail(config, "taro@example.jp", "123456", "change-email"),
    accountRegisteredMail(config, "taro@example.jp", WHEN),
    memberChangedMail(config, "taro@example.jp", WHEN, "電話番号"),
    accountDeletedMail(config, "taro@example.jp", WHEN),
    newDeviceMail(config, "taro@example.jp", WHEN, "iPhone・Safari", "東京都"),
    signUpTakenMail(config, "taro@example.jp", "LINE"),
    adminInviteMail(config, "taro@example.jp"),
    tenantInviteMail(config, "taro@example.jp", "さくら", "member"),
    supportChangedMail(config, "taro@example.jp", WHEN, "email"),
    supportChangedMail(config, "taro@example.jp", WHEN, "phone"),
    supportChangedMail(config, "taro@example.jp", WHEN, "suspend"),
    supportChangedMail(config, "taro@example.jp", WHEN, "resume"),
    emailChangedMail(
      appConfig({ ...config, supportUrl: "https://example.jp/support" }),
      "taro@example.jp",
      WHEN,
      "ne*@example.jp",
    ),
  ];
  for (const m of mails) {
    assert.ok(m);
    assert.doesNotMatch(m.text, /https?:\/\/|member\.example\.jp/, m.subject);
    assert.match(m.text, /テスト会員からのメールにリンクは入っていません/, m.subject);
  }
});

test("通知のメールの本文: 何があったか、日時と内容、操作した本人と心当たりが無い人がすることを、この順に書く", () => {
  const footer =
    "\n\n――\nテスト会員\nテスト会員からのメールにリンクは入っていません。リンク付きのメールは開かずに削除してください。";
  const to = "taro@example.jp";
  assert.equal(
    newDeviceMail(config, to, WHEN, "iPhone・Safari", null)?.text,
    `次の端末またはブラウザから、テスト会員へのログインがありました。\n\n日時：${WHEN}（日本時間）\n端末：iPhone・Safari\n\nご自身のログインであれば、対応は不要です。\n心当たりがない場合は、ブックマークか検索からテスト会員を開き、マイページの「ほかの端末をログアウト」を押してください。あわせて、LINE・Googleのパスワードも変更してください。${footer}`,
  );
  assert.equal(
    signUpTakenMail(config, to, "LINE")?.text,
    `テスト会員の会員登録で、このメールアドレスが入力されました。\n\nこのメールアドレスは会員登録済みです。メールアドレスでログインしてから、マイページで LINE を追加してください。\nお心当たりが無い場合は、このメールは破棄してください。${footer}`,
  );
  assert.equal(
    emailChangedMail(config, to, WHEN, "ne*@example.jp")?.text,
    `テスト会員の会員情報のメールアドレスを変更しました。このアドレスには、今後はお知らせが届きません。\n\n日時：${WHEN}（日本時間）\n新しいメールアドレス：ne*@example.jp\n\nご自身の操作であれば、対応は不要です。\n心当たりがない場合は、ブックマークか検索からテスト会員を開き、ログイン画面の「メールアドレスが使えなくなった方」をご覧ください。顔・指紋、LINE、Google のどれかでログインできれば、マイページでメールアドレスを戻せます。${footer}`,
  );
  const invite = adminInviteMail(config, to);
  assert.deepEqual([invite?.to, invite?.subject], [to, "【テスト会員】管理者への招待"]);
  assert.equal(
    invite?.text,
    `テスト会員の管理者に招待されました。\n\n7日以内に、招待した管理者から伝えられた管理画面のアドレスを開き、「はじめて使う方」にこのメールアドレスを入力してください。\n心当たりがない場合は、このメールを削除してください。${footer}`,
  );
});

test("事業者のスタッフへの招待: 事業者の名前と役割、7 日以内にログインして参加することを書く", () => {
  assert.equal(
    tenantInviteMail(config, "taro@example.jp", "さくら", "admin")?.subject,
    "【テスト会員】事業者の管理者への招待",
  );
  const m = tenantInviteMail(config, "taro@example.jp", "さくらゴルフ", "owner");
  assert.equal(m?.to, "taro@example.jp");
  assert.equal(m?.subject, "【テスト会員】事業者の代表者への招待");
  assert.match(
    m.text,
    /^テスト会員で、「さくらゴルフ」の代表者に招待されました。\n\n7日以内に、招待した方から伝えられた事業者の画面のアドレスを開き、/,
  );
  assert.match(
    m.text,
    /ログインして「参加する」を押してください。\n心当たりがない場合は、このメールを削除してください。/,
  );
});

test("運営が連絡先を直したときの通知: 運営が変えたこと、ログアウトしたこと、次にすることを書く", () => {
  const email = supportChangedMail(config, "taro@example.jp", WHEN, "email");
  assert.deepEqual(
    [email?.to, email?.subject],
    ["taro@example.jp", "【テスト会員】運営がメールアドレスを変更しました"],
  );
  assert.match(
    email.text,
    /^テスト会員の会員情報のメールアドレスを、お問い合わせを受けて運営が変更しました。ログイン中の端末は、すべてログアウトしました。/,
  );
  assert.match(email?.text ?? "", /今後は、新しいメールアドレスでログインしてください。/);
  const phone = supportChangedMail(config, "taro@example.jp", WHEN, "phone");
  assert.equal(phone?.subject, "【テスト会員】運営が電話番号の登録を外しました");
  assert.match(phone?.text ?? "", /次にログインしたときに、お使いの携帯電話番号を入力してください。/);
  for (const m of [email, phone]) {
    assert.match(m?.text ?? "", new RegExp(`日時：${WHEN}（日本時間）`));
    assert.match(
      m?.text ?? "",
      /心当たりがない場合は、ブックマークか検索からテスト会員を開き、ログイン画面の案内に従ってお問い合わせください。/,
    );
  }
});

test("利用の停止・再開の通知: 運営が止めたこと・戻したことと、次にすることを書く", () => {
  const suspend = supportChangedMail(config, "taro@example.jp", WHEN, "suspend");
  assert.equal(suspend?.subject, "【テスト会員】会員情報の利用を停止しました");
  assert.match(
    suspend?.text ?? "",
    /^テスト会員の会員情報の利用を、運営が停止しました。ログイン中の端末は、すべてログアウトしました。\n\n日時：/,
  );
  assert.match(
    suspend?.text ?? "",
    /停止中は、どの方法でもログインできません。ログインしようとすると、お問い合わせ先をご案内します。/,
  );
  const resume = supportChangedMail(config, "taro@example.jp", WHEN, "resume");
  assert.equal(resume?.subject, "【テスト会員】会員情報の利用を再開しました");
  assert.match(resume?.text ?? "", /^テスト会員の会員情報の利用を、運営が再開しました。\n\n日時：/);
  assert.match(resume?.text ?? "", /これまでと同じ方法で、ログインしてご利用ください。/);
});

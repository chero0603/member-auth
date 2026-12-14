import assert from "node:assert/strict";
import { test } from "node:test";
import {
  emailChangedMail,
  type Mail,
  newDeviceMail,
  otpMail,
  phoneChangedMail,
  signUpTakenMail,
} from "../src/domain/mail.ts";
import { appConfig } from "./helpers.ts";

const config = appConfig({ appName: "テスト会員", baseUrl: "https://member.example.jp" });
const WHEN = "2026年12月11日 09:00";

test("ログインのコードのメール: 件名と本文にコードと有効期限を書き、コードを他人に教えないよう注意する", () => {
  const m = otpMail(config, "taro@example.jp", "123456", "sign-in");
  assert.equal(m.to, "taro@example.jp");
  assert.equal(m.subject, "【テスト会員】ログインコード 123456");
  assert.match(m.text, /ログインコードは 123456 です/);
  assert.match(m.text, /5分以内/);
  assert.match(m.text, /他人に教えないでください/);
});

test("メールアドレスの登録・変更のコードは、ログインのコードと文面を分ける", () => {
  const m = otpMail(config, "new@example.jp", "654321", "change-email");
  assert.equal(m.subject, "【テスト会員】確認コード 654321");
  assert.match(m.text, /メールアドレスの登録・変更の確認コードは 654321 です/);
});

test("新しい端末の通知: 日時と端末を書き、地域が分かるときだけ地域も書く", () => {
  const withRegion = newDeviceMail(config, "taro@example.jp", WHEN, "iPhone・Safari", "東京都");
  assert.equal(withRegion.subject, "【テスト会員】新しい端末またはブラウザからログインがありました");
  assert.match(withRegion.text, new RegExp(`日時：${WHEN}（日本時間）`));
  assert.match(withRegion.text, /端末：iPhone・Safari/);
  assert.match(withRegion.text, /地域：東京都付近/);
  assert.match(withRegion.text, /ほかの端末をログアウト/);
  assert.doesNotMatch(newDeviceMail(config, "taro@example.jp", WHEN, "iPhone・Safari", null).text, /地域：/);
});

test("電話番号の通知: 初めてなら「登録」、2 回目からは「変更」と書き、番号は伏せた形だけを書く", () => {
  const first = phoneChangedMail(config, "taro@example.jp", WHEN, "090****5678", true);
  assert.equal(first.subject, "【テスト会員】電話番号を登録しました");
  assert.match(first.text, /電話番号：090\*{4}5678/);
  assert.equal(
    phoneChangedMail(config, "taro@example.jp", WHEN, "090****5678", false).subject,
    "【テスト会員】電話番号を変更しました",
  );
});

test("会員登録のお知らせ: 新規登録で入力したアドレスが会員のものなら、コードの代わりに、ログインしてから追加するよう案内する", () => {
  const m = signUpTakenMail(config, "taro@example.jp", "LINE");
  assert.equal(m.to, "taro@example.jp");
  assert.equal(m.subject, "【テスト会員】会員登録についてのお知らせ");
  assert.match(m.text, /このメールアドレスは会員登録済みです。/);
  assert.match(m.text, /メールアドレスでログインしてから、マイページで LINE を追加してください。/);
  assert.match(m.text, /お心当たりが無い場合は、このメールは破棄してください。/);
  assert.doesNotMatch(m.text, /\d{6}/, "コードは書かない");
  assert.match(signUpTakenMail(config, "taro@example.jp", "Google").text, /マイページで Google を追加/);
});

test("メールアドレスの変更の通知（前のアドレスへ）: 変えた日時と、伏せた新しいアドレスと、心当たりが無いときの案内を書く", () => {
  const m = emailChangedMail(config, "taro@example.jp", WHEN, "ne*@example.jp");
  assert.equal(m.to, "taro@example.jp");
  assert.equal(m.subject, "【テスト会員】メールアドレスを変更しました");
  assert.match(m.text, new RegExp(`日時：${WHEN}（日本時間）`));
  assert.match(m.text, /新しいメールアドレス：ne\*@example\.jp/);
  assert.match(m.text, /ログイン画面の「メールアドレスが使えなくなった方」/);
  // お問い合わせ先が設定されていないときは、お問い合わせを案内せず、ほかのログイン方法で戻せることを書く
  assert.doesNotMatch(m.text, /お問い合わせ/);
  assert.match(m.text, /顔・指紋、LINE、Google のどれかでログインできれば/);
  const emailOnly = emailChangedMail(
    appConfig({ ...config, providers: { line: false, google: false } }),
    "taro@example.jp",
    WHEN,
    "ne*@example.jp",
  );
  assert.match(emailOnly.text, /顔・指紋でログインできれば/, "設定していないログイン方法は書かない");
  assert.doesNotMatch(emailOnly.text, /LINE|Google/);
  const withSupport = emailChangedMail(
    appConfig({ ...config, supportUrl: "https://example.jp/support" }),
    "taro@example.jp",
    WHEN,
    "ne*@example.jp",
  );
  assert.match(withSupport.text, /お問い合わせください/);
  assert.doesNotMatch(withSupport.text, /example\.jp\/support/, "お問い合わせ先の URL は書かない（リンクを入れない）");
});

test("どのメールにもリンクを入れず、リンク付きのメールは偽物だと案内する", () => {
  const mails: Mail[] = [
    otpMail(config, "taro@example.jp", "123456", "sign-in"),
    otpMail(config, "taro@example.jp", "123456", "change-email"),
    newDeviceMail(config, "taro@example.jp", WHEN, "iPhone・Safari", "東京都"),
    phoneChangedMail(config, "taro@example.jp", WHEN, "090****5678", true),
    signUpTakenMail(config, "taro@example.jp", "LINE"),
    emailChangedMail(
      appConfig({ ...config, supportUrl: "https://example.jp/support" }),
      "taro@example.jp",
      WHEN,
      "ne*@example.jp",
    ),
  ];
  for (const m of mails) {
    assert.doesNotMatch(m.text, /https?:\/\/|member\.example\.jp/, m.subject);
    assert.match(m.text, /テスト会員からのメールにリンクは入っていません/, m.subject);
  }
});

test("通知のメールの本文: 何があったか、日時と内容、操作した本人と心当たりが無い人がすることを、この順に書く", () => {
  const footer =
    "\n\n――\nテスト会員\nテスト会員からのメールにリンクは入っていません。リンク付きのメールは開かずに削除してください。";
  const to = "taro@example.jp";
  assert.equal(
    newDeviceMail(config, to, WHEN, "iPhone・Safari", null).text,
    `次の端末またはブラウザから、テスト会員へのログインがありました。\n\n日時：${WHEN}（日本時間）\n端末：iPhone・Safari\n\nご自身のログインであれば、対応は不要です。\n心当たりがない場合は、ブックマークか検索からテスト会員を開き、マイページの「ほかの端末をログアウト」を押してください。あわせて、LINE・Googleのパスワードも変更してください。${footer}`,
  );
  assert.equal(
    signUpTakenMail(config, to, "LINE").text,
    `テスト会員の会員登録で、このメールアドレスが入力されました。\n\nこのメールアドレスは会員登録済みです。メールアドレスでログインしてから、マイページで LINE を追加してください。\nお心当たりが無い場合は、このメールは破棄してください。${footer}`,
  );
  assert.equal(
    emailChangedMail(config, to, WHEN, "ne*@example.jp").text,
    `テスト会員の会員情報のメールアドレスを変更しました。このアドレスには、今後はお知らせが届きません。\n\n日時：${WHEN}（日本時間）\n新しいメールアドレス：ne*@example.jp\n\nご自身の操作であれば、対応は不要です。\n心当たりがない場合は、ブックマークか検索からテスト会員を開き、ログイン画面の「メールアドレスが使えなくなった方」をご覧ください。顔・指紋、LINE、Google のどれかでログインできれば、マイページでメールアドレスを戻せます。${footer}`,
  );
  for (const [first, did] of [
    [true, "登録"],
    [false, "変更"],
  ] as const) {
    assert.equal(
      phoneChangedMail(config, to, WHEN, "090****5678", first).text,
      `テスト会員の会員情報の電話番号を${did}しました。\n\n日時：${WHEN}（日本時間）\n電話番号：090****5678\n\nご自身の操作であれば、対応は不要です。\n心当たりがない場合は、ブックマークか検索からテスト会員を開いてログインし、マイページで電話番号を変更して「ほかの端末をログアウト」を押してください。${footer}`,
    );
  }
});

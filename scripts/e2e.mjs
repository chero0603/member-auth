// ローカルでの通し確認。使い方: npm test（型チェックのあとに実行する）
//
// - 別ポート（OS が選ぶ空いているポート）・別の保存先（.wrangler/e2e）で wrangler dev を起動するので、
//   ふだんの npm run dev のデータには触れない。
// - メールは送らず（MAIL_TRANSPORT=console）、ログに出たコードを読み取る。
//   09-leaks-and-mail.mjs の終わりの 3 項目は、設定を変えて起動し直す（メールの送り先を届かないアドレスにして送れなかったときの
//   画面を確かめる、お問い合わせ先を無しにする、ここで起動する仮の SMTP サーバーに送る（MAIL_TRANSPORT=smtp））。
// - 「10分たったセッション」は、ローカル D1 の SQLite ファイルを直接書き換えて作る。
// - パスキーは Playwright（Chromium）の仮想認証器で確かめる。Chromium がなければ最初に自動でダウンロードする。
// 準備をして wrangler dev を起動し（harness.mjs）、項目のファイルを順に読む
import { db, stopDev } from "../e2e/harness.mjs";
import { passed } from "../e2e/helpers.mjs";

await import("../e2e/01-screens.mjs");
await import("../e2e/02-email-signup.mjs");
await import("../e2e/03-devices.mjs");
await import("../e2e/04-reauth.mjs");
await import("../e2e/05-mypage.mjs");
await import("../e2e/10-member-notifications.mjs");
await import("../e2e/06-line-signup.mjs");
await import("../e2e/07-google-signup.mjs");
await import("../e2e/08-login-methods.mjs");
await import("../e2e/12-admin-auth.mjs");
await import("../e2e/13-tenants.mjs");
await import("../e2e/14-staff.mjs");
await import("../e2e/15-admin-members.mjs");
await import("../e2e/16-member-suspension.mjs");
await import("../e2e/09-leaks-and-mail.mjs");
await import("../e2e/11-guide.mjs");

console.log(`\nすべての確認が通りました（${passed}件）`);
db.close();
stopDev();
process.exit(0);

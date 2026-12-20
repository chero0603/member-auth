// 仮想のパスキーを持つブラウザと、サービス管理者の登録の手順。e2e の 12（管理者）・13（事業者）が使う
import { B, log, resetThrottle } from "./harness.mjs";
import { codeOf, waitMail } from "./helpers.mjs";

/** 仮想のパスキーを持つブラウザ。problems に、ブラウザのエラー（CSP 違反を含む）がたまる */
export async function openPasskeyBrowser(browser) {
  const context = await browser.newContext({ locale: "ja-JP" });
  const page = await context.newPage();
  const problems = [];
  page.on("console", (m) => m.type() === "error" && problems.push(m.text()));
  page.on("pageerror", (e) => problems.push(String(e)));
  const cdp = await context.newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: {
      protocol: "ctap2",
      transport: "internal",
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });
  return { context, page, problems };
}

const adminMail = (email, mark) => waitMail((m) => m.to === email && /管理画面】認証コード/.test(m.subject), mark);

/** 管理画面で、メールのコードまで済ませて、パスキーの登録の画面を開く */
export async function enterAdminCode(page, email) {
  resetThrottle();
  const mark = log.length;
  await page.goto(`${B}/admin/login`);
  await page.fill("#email", email);
  await page.click("text=コードを送る");
  await page.waitForURL(`${B}/admin/login/code`);
  await page.fill("#otp", codeOf(await adminMail(email, mark)));
  await page.click("text=確認する");
  await page.waitForURL(`${B}/admin/passkey`);
}

/** パスキーを登録して、パスキーで管理画面にログインする */
export async function registerAdminPasskey(page) {
  await page.click("text=パスキーを登録する");
  await page.waitForURL(`${B}/admin/login`);
  await page.click("text=パスキーでログインする");
  await page.waitForURL(`${B}/admin`);
}

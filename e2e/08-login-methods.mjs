// e2e の項目: ログイン方法の解除、入力欄の検査（Playwright）、パスキー、退会。scripts/e2e.mjs が順に読む（準備と共通の部品は harness.mjs・helpers.mjs）
import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { setTimeout as sleep } from "node:timers/promises";
import { A, NEW_EMAIL, OTHER, PHONE_A2, codeOf, mails, step, waitMail } from "./helpers.mjs";
import { B, ageSessions, db, log, one, q, resetThrottle, userId } from "./harness.mjs";

await step("ログイン方法の解除（最後のログイン方法は外せない）", async () => {
  const uid = userId(NEW_EMAIL);
  const now = new Date().toISOString();
  const addGoogle = () =>
    db
      .prepare(
        'INSERT INTO "account" ("id", "accountId", "providerId", "userId", "createdAt", "updatedAt") VALUES (?, ?, ?, ?, ?, ?)',
      )
      .run(randomUUID(), "google-sub-1", "google", uid, now, now);
  addGoogle();
  const withGoogle = await A.get("/mypage");
  assert.match(withGoogle.text, /href="\/unlink\/google"/);
  assert.doesNotMatch(
    withGoogle.text,
    /メールアドレスが使えなくなったときのために/,
    "ほかのログイン方法があれば勧めない",
  );
  // メールアドレスが未確認ならメールでログインできないので、Google が最後の方法になる
  db.prepare('UPDATE "user" SET "emailVerified" = 0 WHERE "id" = ?').run(uid);
  assert.doesNotMatch((await A.get("/mypage")).text, /href="\/unlink\/google"/, "最後の方法には解除を出さない");
  const failedMark = log.length;
  assert.equal((await A.post("/unlink/google")).location, "/mypage", "解除しない");
  await sleep(500);
  assert.equal(
    mails(failedMark).filter((mail) => mail.to === NEW_EMAIL && /会員情報を変更しました/.test(mail.subject)).length,
    0,
    "失敗したログイン方法の解除では通知しない",
  );
  assert.equal(q('SELECT 1 FROM "account" WHERE "userId" = ? AND "providerId" = ?', uid, "google").length, 1);
  const mark = log.length;
  db.prepare('UPDATE "user" SET "emailVerified" = 1 WHERE "id" = ?').run(uid);
  assert.equal((await A.get("/unlink/google")).status, 200);
  assert.equal((await A.post("/unlink/google")).location, "/mypage?done=unlinked");
  assert.equal(q('SELECT 1 FROM "account" WHERE "userId" = ? AND "providerId" = ?', uid, "google").length, 0);
  const notice = await waitMail((m) => m.to === NEW_EMAIL && /会員情報を変更しました/.test(m.subject), mark);
  assert.match(notice.body, /「ログイン方法」/);
});

await step("本人確認の途中で別の会員としてログインすると、操作を中止する", async () => {
  ageSessions(userId(NEW_EMAIL));
  assert.equal((await A.get("/account/delete")).location, "/reauth");
  await A.loginByEmail(OTHER); // 本人確認画面を開いたまま、別のアドレスでログイン
  const done = await A.get("/reauth/done");
  assert.equal(done.status, 200);
  assert.match(done.text, /操作を中止しました/);
  assert.ok(userId(NEW_EMAIL), "退会されていない");
  await A.post("/logout");
  await A.loginByEmail(NEW_EMAIL);
});

await step(
  "入力欄は、離れたときに整形して確かめ、直すとすぐ消す。JavaScript が無くても同じ文を出す（Playwright）",
  async () => {
    const browser = await chromium.launch();
    try {
      /** context でメールのコードを確かめて、新規登録の画面まで進む（フォームの送信だけを使う） */
      const toSignUp = async (context, email) => {
        const page = await context.newPage();
        resetThrottle();
        const mark = log.length;
        await page.goto(`${B}/login/email`);
        await page.fill("#email", email);
        await page.click("text=コードを送る");
        await page.waitForURL(`${B}/login/email/code`);
        await page.fill("#otp", codeOf(await waitMail((m) => m.to === email, mark)));
        await page.click("text=確認する");
        await page.waitForURL(`${B}/signup`);
        return page;
      };

      const context = await browser.newContext({ locale: "ja-JP" });
      const page = await toSignUp(context, "ui.check@example.com");
      const problems = [];
      page.on("console", (m) => m.type() === "error" && problems.push(m.text()));
      page.on("pageerror", (e) => problems.push(String(e)));
      const errorOf = (id) => page.locator(`#${id}-error`);

      // ひらがなは、欄を離れるとカタカナに直る
      await page.fill("#familyNameKana", "やまだ");
      await page.press("#familyNameKana", "Tab");
      assert.equal(await page.inputValue("#familyNameKana"), "ヤマダ");
      assert.equal(await errorOf("familyNameKana").isHidden(), true);
      // ハイフンつきの電話番号は、欄を離れるとハイフンなしになる
      await page.fill("#phone", "０９０-１２３４-５６７８");
      await page.press("#phone", "Tab");
      assert.equal(await page.inputValue("#phone"), "09012345678");
      // 入力の途中では誤りを出さない
      await page.fill("#givenNameKana", "山");
      assert.equal(await errorOf("givenNameKana").isHidden(), true, "欄を離れるまで出さない");
      // 欄を離れると誤りを出し、直すとすぐ消す
      await page.press("#givenNameKana", "Tab");
      assert.equal(await errorOf("givenNameKana").textContent(), "メイはカタカナで入力してください。");
      assert.equal(await page.getAttribute("#givenNameKana", "aria-invalid"), "true");
      await page.fill("#givenNameKana", "たろう");
      assert.equal(await errorOf("givenNameKana").isHidden(), true, "直したらすぐ消す");
      assert.equal(await page.getAttribute("#givenNameKana", "aria-invalid"), null);
      // 何も入れていない欄は、離れても誤りを出さない
      await page.focus("#familyName");
      await page.press("#familyName", "Tab");
      assert.equal(await errorOf("familyName").isHidden(), true);
      // ここまでスクリプトが動いて、ブラウザのエラー（CSP 違反を含む）がない。この先の送信は、誤りがあるので
      // 400 で応答し、ブラウザはそれを「読み込みの失敗」として記録するため、ここで確かめる
      assert.equal(problems.join("\n"), "", "ブラウザのエラーがない");
      // 送ると（ボタンは止めない）、サーバーが確かめ、上の誤りの一覧にフォーカスを移す
      await page.click("button[type=submit]");
      await page.waitForSelector(".error-summary");
      assert.equal(await page.evaluate(() => document.activeElement?.classList.contains("error-summary")), true);
      assert.equal(await page.locator(".error-summary a[href='#familyName']").textContent(), "姓を入力してください。");
      // サーバーだけが分かる誤り（ほかの会員の番号）は、欄を離れても値を変えるまで残る
      await page.fill("#familyName", "山田");
      await page.fill("#givenName", "太郎");
      await page.fill("#givenNameKana", "タロウ");
      await page.fill("#phone", PHONE_A2.stored);
      await page.click("button[type=submit]");
      await page.waitForSelector(".error-summary a[href='#phone']");
      await page.focus("#phone");
      await page.press("#phone", "Tab");
      assert.match((await errorOf("phone").textContent()) ?? "", /ほかの会員情報で登録されています/);
      assert.equal(await page.getAttribute("#phone", "aria-invalid"), "true");
      await page.fill("#phone", "07012349999");
      assert.equal(await errorOf("phone").isHidden(), true, "番号を変えたら消す");
      await context.close();

      // JavaScript が無くても、送るとサーバーが同じ整形と検査をして、同じ文を出す
      const noJs = await browser.newContext({ locale: "ja-JP", javaScriptEnabled: false });
      const plain = await toSignUp(noJs, "ui.nojs@example.com");
      await plain.fill("#familyName", "山田");
      await plain.fill("#givenName", "太郎");
      await plain.fill("#familyNameKana", "やまだ");
      await plain.fill("#givenNameKana", "山");
      await plain.fill("#phone", "090-1234-5678");
      await plain.click("button[type=submit]");
      await plain.waitForSelector(".error-summary");
      assert.equal(await plain.locator("#givenNameKana-error").textContent(), "メイはカタカナで入力してください。");
      assert.equal(await plain.inputValue("#familyNameKana"), "ヤマダ", "サーバーも同じく直して戻す");
      assert.equal(await plain.inputValue("#phone"), "09012345678");
      await noJs.close();
    } finally {
      await browser.close();
    }
  },
);

await step("パスキーの登録・ログイン・本人確認・削除（Playwright の仮想認証器）", async () => {
  const PK_EMAIL = "hanako@example.com";
  const browser = await chromium.launch();
  try {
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

    resetThrottle();
    let mark = log.length;
    await page.goto(`${B}/login/email`);
    await page.fill("#email", PK_EMAIL);
    await page.click("text=コードを送る");
    await page.waitForURL(`${B}/login/email/code`);
    await page.fill("#otp", codeOf(await waitMail((m) => m.to === PK_EMAIL, mark)));
    await page.click("text=確認する");
    await page.waitForURL(`${B}/signup`);
    await page.fill("#familyName", "佐藤");
    await page.fill("#givenName", "花子");
    await page.fill("#familyNameKana", "さとう");
    await page.fill("#givenNameKana", "はなこ");
    await page.fill("#phone", "090-5555-6666");
    await page.click("text=登録する");
    await page.waitForURL(`${B}/mypage?done=registered`);

    // 完了の案内にも同じ文があるので、ボタン（リンク）を選ぶ
    await page.click("a[href='/passkeys/add']");
    await page.waitForURL(`${B}/passkeys/add`);
    mark = log.length;
    await page.click("text=この端末に保存する");
    await page.waitForURL(`${B}/mypage?done=passkey`);
    const registered = await waitMail((m) => m.to === PK_EMAIL && /会員情報を変更しました/.test(m.subject), mark);
    assert.match(registered.body, /「パスキー」/);
    assert.equal(
      await page.locator("text=メールアドレスが使えなくなったときのために").count(),
      0,
      "パスキーがあれば勧めない",
    );
    const uid = userId(PK_EMAIL);
    const pk = one('SELECT "id" FROM "passkey" WHERE "userId" = ?', uid);
    assert.ok(pk, "パスキーが保存された");
    assert.match(await page.content(), /顔・指紋（パスキー）/);

    await page.click("text=ログアウト");
    await page.waitForURL(`${B}/`);
    await page.click("text=顔・指紋でログイン");
    await page.waitForURL(`${B}/mypage`);

    ageSessions(uid);
    await page.goto(`${B}/passkeys/${pk.id}/delete`);
    await page.waitForURL(`${B}/reauth`);
    await page.click("text=顔・指紋で確認");
    await page.waitForURL(`${B}/passkeys/${pk.id}/delete`);
    mark = log.length;
    await page.click("button:has-text('削除する')");
    await page.waitForURL(`${B}/mypage?done=passkey-deleted`);
    const removed = await waitMail((m) => m.to === PK_EMAIL && /会員情報を変更しました/.test(m.subject), mark);
    assert.match(removed.body, /「パスキー」/);
    assert.equal(q('SELECT 1 FROM "passkey" WHERE "userId" = ?', uid).length, 0);
    assert.deepEqual(problems, [], "ブラウザのエラー（CSP 違反を含む）がない");
  } finally {
    await browser.close();
  }
});

await step(
  "退会すると会員情報と関連データが消え（操作の記録は 1 年残る）、アイコンの画像も見られなくなる",
  async () => {
    const uid = userId(NEW_EMAIL);
    const { iconKey } = one('SELECT "iconKey" FROM "user" WHERE "id" = ?', uid);
    assert.ok(iconKey, "マイページの項目で登録したアイコンが残っている");
    assert.equal((await fetch(`${B}/icons/${iconKey}.webp`)).status, 200);
    const mark = log.length;
    assert.equal((await A.get("/account/delete")).status, 200);
    assert.equal((await A.post("/account/delete")).location, "/?done=deleted");
    assert.equal((await A.get("/api/me")).status, 401);
    assert.match((await A.get("/?done=deleted")).text, /退会しました/);
    const notice = await waitMail((m) => m.to === NEW_EMAIL && /退会が完了しました/.test(m.subject), mark);
    assert.match(notice.body, /日時：/);
    assert.doesNotMatch(notice.body, /https?:\/\/|mailto:/);
    for (const table of ["user", "session", "account", "knownDevice", "passkey"]) {
      const col = table === "user" ? "id" : "userId";
      assert.equal(q(`SELECT 1 FROM "${table}" WHERE "${col}" = ?`, uid).length, 0, table);
    }
    // 操作の記録は会員の ID・端末名・日時だけで、退会のあとも残る（1 年を過ぎたら毎日の掃除で消える）
    const kept = q('SELECT "action" FROM "auditLog" WHERE "actorType" = ? AND "actorId" = ?', "member", uid);
    assert.ok(
      kept.some((r) => r.action === "account.delete"),
      "退会の記録",
    );
    assert.ok(
      kept.some((r) => r.action === "account.sign_in"),
      "ログインの記録も残る",
    );
    assert.equal((await fetch(`${B}/icons/${iconKey}.webp`)).status, 404);
  },
);

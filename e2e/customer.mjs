import assert from "node:assert/strict";
import { chromium } from "playwright";
import { setTimeout as sleep } from "node:timers/promises";
import { A, NEW_EMAIL, PHONE_A2, mails, waitMail } from "./helpers.mjs";
import { B, log } from "./harness.mjs";
/** お客様情報の編集の画面を開き、保存に要る版を読む */
export async function revision(client) {
  const page = await client.get("/mypage?edit=customer");
  const match = page.text.match(/name="revision" value="([a-f0-9]+)"/);
  assert.ok(match);
  return match[1];
}

export async function changeCustomer() {
  const values = {
    revision: await revision(A),
    familyName: "山田",
    givenName: "春",
    familyNameKana: "やまだ",
    givenNameKana: "はる",
    phone: PHONE_A2.input,
  };
  const before = (await A.get("/api/me")).text;
  const failedMark = log.length;
  const invalid = await A.post("/mypage/customer", { ...values, phone: "123" });
  assert.equal((await A.get("/api/me")).text, before);
  assert.equal(invalid.status, 400);
  assert.match(invalid.text, /value="春"/);
  await sleep(500);
  assert.equal(
    mails(failedMark).filter((mail) => mail.to === NEW_EMAIL && mail.subject.includes("会員情報を変更しました")).length,
    0,
    "失敗した一括保存では通知しない",
  );
  const firstMark = log.length;
  assert.equal((await A.post("/mypage/customer", values)).location, "/mypage?done=customer#customer");
  await waitMail(
    (mail) =>
      mail.to === NEW_EMAIL && mail.subject.includes("会員情報を変更しました") && mail.body.includes("「お客様情報」"),
    firstMark,
  );
  await sleep(500);
  assert.equal(
    mails(firstMark).filter((mail) => mail.to === NEW_EMAIL && mail.subject.includes("会員情報を変更しました")).length,
    1,
    "複数項目を一括保存しても通知は 1 通",
  );
  assert.match((await A.get("/mypage")).text, /ヤマダ ハル/);
  const secondMark = log.length;
  assert.equal(
    (
      await A.post("/mypage/customer", {
        ...values,
        revision: await revision(A),
        givenName: "太郎",
        givenNameKana: "タロウ",
      })
    ).status,
    302,
  );
  await waitMail(
    (mail) =>
      mail.to === NEW_EMAIL && mail.subject.includes("会員情報を変更しました") && mail.body.includes("「お客様情報」"),
    secondMark,
  );
  await sleep(500);
  assert.equal(
    mails(secondMark).filter((mail) => mail.to === NEW_EMAIL && mail.subject.includes("会員情報を変更しました")).length,
    1,
  );
  assert.match((await A.get("/mypage")).text, /山田 太郎/);
  const unchangedMark = log.length;
  assert.equal(
    (
      await A.post("/mypage/customer", {
        ...values,
        revision: await revision(A),
        givenName: "太郎",
        givenNameKana: "タロウ",
      })
    ).location,
    "/mypage?done=customer#customer",
  );
  await sleep(500);
  assert.equal(
    mails(unchangedMark).filter((mail) => mail.to === NEW_EMAIL && mail.subject.includes("会員情報を変更しました"))
      .length,
    0,
    "無変更なら通知しない",
  );
}
/** 電話番号を変えたあと（changeCustomer）の、マイページの最近の操作 */
export async function customerHistory() {
  const page = (await A.get("/mypage")).text;
  const section = /<section id="history">([\s\S]*?)<\/section>/.exec(page)?.[1] ?? assert.fail("最近の操作が無い");
  // 行は「操作」と「日時・端末名」。新しい順
  const items = [...section.matchAll(/<strong>(.*?)<\/strong><br><span class="sub">[^・<]*・(.*?)<\/span>/g)].map(
    (m) => `${m[1]} ${m[2]}`,
  );
  assert.equal(items[0], "電話番号を変更 iPhone・Safari", "最後に変えた電話番号がいちばん上");
  assert.ok(items.includes("ログイン iPhone・Safari"), items.join("\n"));
  assert.doesNotMatch(section, new RegExp([NEW_EMAIL, PHONE_A2.stored].join("|")), "連絡先は出さない");
}

export async function cancelCustomer() {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 375, height: 812 } });
    await page.context().addCookies([...A.cookies].map(([name, value]) => ({ name, value, url: B })));
    // 以前の固定 URL だけに、お客様情報の横並び指定がない旧 CSS が残った状態を再現する。
    await page.route(
      (url) => url.pathname === "/assets/app.css" && !url.search,
      async (route) => {
        const response = await route.fetch();
        await route.fulfill({ response, body: (await response.text()) + "\n#customer .customer-row{display:block}" });
      },
    );
    await page.goto(B + "/mypage");
    for (const width of [1280, 375]) {
      await page.setViewportSize({ width, height: 812 });
      await checkCustomerButtons(page);
    }
    const section = page.locator("#customer");
    await section.getByText("編集").click();
    const current = await page.inputValue("#familyName");
    await page.fill("#familyName", "取消");
    await section.getByText("キャンセル").click();
    await section.getByText("編集").click();
    assert.equal(await page.inputValue("#familyName"), current);
    await section.getByText("キャンセル").click();
    await section.getByText("変更").click();
    assert.equal(new URL(page.url()).pathname, "/email/change");
  } finally {
    await browser.close();
  }
}

export async function rejectDuplicate(J, names, TAKEN) {
  const before = (await J.get("/api/me")).text;
  const rejected = await J.post("/mypage/customer", {
    ...names,
    revision: await revision(J),
    familyName: "佐藤",
    phone: PHONE_A2.input,
  });
  assert.equal((await J.get("/api/me")).text, before);
  assert.equal(rejected.status, 400);
  assert.match(rejected.text, TAKEN);
  assert.match((await J.get("/mypage")).text, /鈴木 次郎/);
  return rejected;
}

async function checkCustomerButtons(page) {
  const box = async (selector) => {
    const rect = await page.locator(selector).first().boundingBox();
    assert.ok(rect, selector);
    return rect;
  };
  const profile = await box("#public-profile summary .btn-small");
  const login = await box(".rows li .btn-small");
  const title = await box("#customer h2");
  const edit = await box("#customer .btn-small");
  const email = await box("#customer dt .btn-small");
  for (const button of [edit, email]) {
    assert.equal(button.width, profile.width);
    assert.equal(button.x + button.width, profile.x + profile.width);
    assert.equal(button.x + button.width, login.x + login.width);
  }
  assert.ok(edit.x >= title.x + title.width);
  assert.ok(Math.abs(edit.y + edit.height / 2 - title.y - title.height / 2) < 1);
}

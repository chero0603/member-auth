import assert from "node:assert/strict";
import { chromium } from "playwright";
import { A, PHONE_A2 } from "./helpers.mjs";
import { B } from "./harness.mjs";
async function revision(client) {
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
  const invalid = await A.post("/mypage/customer", { ...values, phone: "123" });
  assert.equal((await A.get("/api/me")).text, before);
  assert.equal(invalid.status, 400);
  assert.match(invalid.text, /value="春"/);
  assert.equal((await A.post("/mypage/customer", values)).location, "/mypage?done=customer#customer");
  assert.match((await A.get("/mypage")).text, /ヤマダ ハル/);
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
  assert.match((await A.get("/mypage")).text, /山田 太郎/);
}
export async function cancelCustomer() {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 375, height: 812 } });
    await page.context().addCookies([...A.cookies].map(([name, value]) => ({ name, value, url: B })));
    await page.goto(B + "/mypage");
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
}

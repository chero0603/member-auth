// e2e の項目: 新しい端末からのログインの通知。scripts/e2e.mjs が順に読む（準備と共通の部品は harness.mjs・helpers.mjs）
import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import { A, Bdev, EMAIL, mails, step, waitMail } from "./helpers.mjs";
import { log, q, userId } from "./harness.mjs";

await step("別の端末Bでログインすると通知メールが届く", async () => {
  const mark = log.length;
  await Bdev.loginByEmail(EMAIL);
  const mail = await waitMail((m) => m.to === EMAIL && /新しい端末/.test(m.subject), mark);
  assert.match(mail.body, /Windows・Chrome/);
  assert.doesNotMatch(mail.body, /https?:\/\//);
  assert.equal(q('SELECT 1 FROM "knownDevice" WHERE "userId" = ?', userId(EMAIL)).length, 2);
});

await step("端末Aのマイページに新しい端末の警告が出る（端末B自身には出ない）", async () => {
  const a = await A.get("/mypage");
  assert.match(a.text, /新しい端末からのログイン/);
  assert.match(a.text, /Windows・Chrome/);
  const b = await Bdev.get("/mypage");
  assert.doesNotMatch(b.text, /新しい端末からのログイン/);
});

await step("同じ端末でログインし直しても通知しない", async () => {
  assert.equal((await A.post("/logout")).location, "/");
  assert.equal((await A.get("/api/me")).status, 401);
  const mark = log.length;
  await A.loginByEmail(EMAIL);
  await sleep(1000);
  assert.equal(mails(mark).filter((m) => /新しい端末/.test(m.subject)).length, 0);
});

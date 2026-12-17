// e2e の項目: 会員情報の変更通知。scripts/e2e.mjs が順に読む
import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import { A, NEW_EMAIL, mails, step, waitMail } from "./helpers.mjs";
import { log } from "./harness.mjs";
import { closeImages, stripes } from "./images.mjs";

await step("会員情報変更の完了通知: メール・お客様情報・名前・公開プロフィール", async () => {
  for (const change of ["メールアドレス", "お客様情報", "お名前"]) {
    const notice = await waitMail(
      (mail) =>
        mail.to === NEW_EMAIL && /会員情報を変更しました/.test(mail.subject) && mail.body.includes(`「${change}」`),
      0,
    );
    assert.match(notice.body, /日時：/);
    assert.doesNotMatch(notice.body, /https?:\/\/|mailto:/);
  }

  const mark = log.length;
  const image = await stripes(64, 64, ["#00ff00"]);
  try {
    await A.upload("/mypage/public-profile", {
      username: "通知の確認",
      icon: { bytes: image, name: "profile.png", type: "image/png" },
    });
    const notice = await waitMail(
      (mail) =>
        mail.to === NEW_EMAIL &&
        /会員情報を変更しました/.test(mail.subject) &&
        mail.body.includes("「公開プロフィール」"),
      mark,
    );
    assert.doesNotMatch(notice.body, /https?:\/\/|mailto:/);
  } finally {
    await closeImages();
  }

  const unchangedAt = log.length;
  assert.equal(
    (await A.post("/mypage/public-profile", { username: "通知の確認" })).location,
    "/mypage?done=public-profile#public-profile",
  );
  await sleep(500);
  assert.equal(mails(unchangedAt).filter((mail) => mail.to === NEW_EMAIL).length, 0, "無変更なら通知しない");
});

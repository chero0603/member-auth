// e2e の項目: 10分ルールと本人確認。scripts/e2e.mjs が順に読む（準備と共通の部品は harness.mjs・helpers.mjs）
import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import {
  A,
  CODE_ATTRS,
  EMAIL,
  HINT,
  assertField,
  assertFieldError,
  codeOf,
  mails,
  step,
  waitMail,
} from "./helpers.mjs";
import { ageSessions, log, q, resetThrottle, userId } from "./harness.mjs";

await step("ログインから10分以内なら、本人確認なしで重要操作の画面を開ける", async () => {
  assert.equal((await A.get("/email/change")).status, 200);
  // マイページのお知らせのコードも、表が自分で持つものだけを引く（constructor などは何も出さない）
  assert.match((await A.get("/mypage?done=customer")).text, /class="alert info"/);
  for (const code of ["constructor", "toString", "__proto__", "unknown"]) {
    const page = await A.get(`/mypage?done=${code}`);
    assert.equal(page.status, 200, code);
    assert.doesNotMatch(page.text, /class="alert info"/, code);
  }
});

await step("10分たつと、重要操作は本人確認画面に回される（API の直接呼び出しも拒否）", async () => {
  ageSessions(userId(EMAIL));
  const r = await A.get("/email/change");
  assert.equal(r.location, "/reauth");
  const page = await A.get("/reauth");
  assert.match(page.text, /メールアドレスの登録・変更/);
  assert.match(page.text, /メール（taro@example\.com）にコードを送る/);
  assert.doesNotMatch(page.text, /LINEで確認/, "未登録の方法は出さない");
  // 本人確認のエラーのコードも、表が自分で持つものだけを引く
  for (const code of ["constructor", "toString", "__proto__", "unknown"]) {
    const p = await A.get(`/reauth?error=${code}`);
    assert.match(p.text, /role="alert">本人確認ができませんでした。もう一度お試しください。</, code);
  }
  const api = await A.json("/api/auth/link-social", { provider: "google" });
  assert.equal(api.status, 403);
  assert.equal(JSON.parse(api.text).code, "SESSION_NOT_FRESH");
  // マイページ（端末一覧）は古いセッションでも見られる
  assert.equal((await A.get("/mypage")).status, 200);
});

await step("メールのコードで本人確認すると元の操作に戻り、古いセッションは消える", async () => {
  resetThrottle();
  const uid = userId(EMAIL);
  const before = q('SELECT "id" FROM "session" WHERE "userId" = ?', uid).map((r) => r.id);
  const mark = log.length;
  const sent = await A.post("/reauth/email");
  assert.equal(sent.status, 200);
  const mail = await waitMail((m) => m.to === EMAIL, mark);
  assertField(sent.text, "otp", HINT.code, CODE_ATTRS);
  const wrong = await A.post("/reauth/email/verify", { otp: codeOf(mail) === "000000" ? "111111" : "000000" });
  assert.equal(wrong.status, 400);
  assertFieldError(wrong.text, "otp", "コードが違います。もう一度入力してください。");
  assert.match(wrong.text, /<input id="otp"[^>]*value="(000000|111111)"/, "入力した内容は残す");
  const verified = await A.post("/reauth/email/verify", { otp: codeOf(mail) });
  assert.equal(verified.location, "/reauth/done");
  const done = await A.get("/reauth/done");
  assert.equal(done.location, "/email/change");
  assert.equal((await A.get("/email/change")).status, 200);
  const after = q('SELECT "id" FROM "session" WHERE "userId" = ?', uid).map((r) => r.id);
  assert.equal(after.length, before.length, "端末Aのセッションは入れ替わるだけ");
  await sleep(500);
  assert.equal(mails(mark).filter((m) => /新しい端末/.test(m.subject)).length, 0);
});

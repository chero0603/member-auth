// e2e の項目: ログイン画面、他サイトからの送信、閉じた API、LINE・Google の転送先。scripts/e2e.mjs が順に読む（準備と共通の部品は harness.mjs・helpers.mjs）
import assert from "node:assert/strict";
import { PHONE_A, anon, step } from "./helpers.mjs";
import { B, userId } from "./harness.mjs";

await step("ログイン画面とセキュリティヘッダー", async () => {
  const r = await anon.get("/");
  assert.equal(r.status, 200);
  assert.match(r.headers.get("content-security-policy"), /frame-ancestors 'none'/);
  assert.match(
    r.headers.get("content-security-policy"),
    /form-action 'self' https:\/\/access\.line\.me https:\/\/accounts\.google\.com/,
  );
  assert.equal(r.headers.get("x-frame-options"), "DENY");
  assert.equal(r.headers.get("referrer-policy"), "strict-origin-when-cross-origin", "URL をほかのサイトに渡さない");
  assert.equal(r.headers.get("cache-control"), "no-store");
  for (const label of ["LINEでログイン", "Googleでログイン", "メールアドレスでログイン", "顔・指紋でログイン"]) {
    assert.ok(r.text.includes(label), label);
  }
  assert.doesNotMatch(r.text, /電話番号|SMS/, "電話番号でのログインは出さない");
  // エラーのコードは、文言の表が自分で持つものだけを引く（constructor などは、知らないコードと同じ表示）
  for (const code of ["constructor", "toString", "__proto__", "unknown"]) {
    const page = await anon.get(`/?error=${code}`);
    assert.match(page.text, /role="alert">ログインできませんでした。もう一度お試しください。</, code);
  }
});

await step("他サイトからのフォーム送信は 403", async () => {
  const res = await fetch(`${B}/login/email`, {
    method: "POST",
    headers: { origin: "https://evil.example", "content-type": "application/x-www-form-urlencoded" },
    body: "email=a%40example.com",
    redirect: "manual",
  });
  assert.equal(res.status, 403);
});

await step("画面から呼ぶ API は /api/auth から直接は呼べない（404）", async () => {
  for (const path of [
    "/email-otp/send-verification-otp",
    "/sign-in/email-otp",
    "/email-otp/request-email-change",
    "/change-email",
    "/update-user",
    "/phone-number/send-otp",
    "/phone-number/verify",
    "/sign-in/phone-number",
    // 新規登録の完了（会員とセッションを作る）は、画面の /signup からだけ呼ぶ
    "/signup/complete",
  ]) {
    const r = await anon.json(`/api/auth${path}`, {
      email: "a@example.com",
      familyName: "山田",
      givenName: "太郎",
      familyNameKana: "ヤマダ",
      givenNameKana: "タロウ",
      type: "sign-in",
      phoneNumber: "+819011112222",
      code: "123456",
    });
    assert.equal(r.status, 404, path);
  }
  assert.equal(userId("a@example.com"), undefined);
});

await step("電話番号でのログインと、SMS での本人確認は無い（404）", async () => {
  for (const path of ["/login/phone", "/login/phone/code"]) assert.equal((await anon.get(path)).status, 404, path);
  for (const path of [
    "/login/phone",
    "/login/phone/resend",
    "/login/phone/verify",
    "/reauth/phone",
    "/reauth/phone/verify",
  ]) {
    assert.equal((await anon.post(path, { phone: PHONE_A.input, otp: "123456" })).status, 404, path);
  }
});

await step("未ログインでは /api/me は 401、マイページはログイン画面へ", async () => {
  assert.equal((await anon.get("/api/me")).status, 401);
  assert.equal((await anon.get("/mypage")).location, "/");
});

await step("LINE ログインの転送先（メールアドレスの権限は求めない）", async () => {
  const r = await anon.post("/login/line");
  const url = new URL(r.location);
  assert.equal(url.origin, "https://access.line.me");
  assert.equal(url.searchParams.get("scope"), "openid profile");
  assert.equal(url.searchParams.get("redirect_uri"), `${B}/api/auth/callback/line`);
});

await step("Google ログインの転送先（アカウント選択を出す）", async () => {
  const r = await anon.post("/login/google");
  const url = new URL(r.location);
  assert.equal(url.origin, "https://accounts.google.com");
  assert.equal(url.searchParams.get("prompt"), "select_account");
});

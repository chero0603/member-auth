// 新規登録の途中（docs/rules.md「会員は、必須の情報がそろって確かめられた時点で作る」）。会員の作成を止める判定と、途中の情報の期限
import assert from "node:assert/strict";
import { decision as test } from "./decision.ts";
import {
  SIGNUP_ACCOUNT_TAKEN,
  SIGNUP_COOKIE_MAX_AGE_SEC,
  SIGNUP_EMAIL_TAKEN,
  SIGNUP_METHOD,
  SIGNUP_PHONE_TAKEN,
  SIGNUP_REQUIRED,
  SIGNUP_TTL_SEC,
  reusableAt,
  signUpCookieName,
  signUpDataSchema,
  signUpExpiresAt,
  signUpGate,
  signUpMarkExpiresAt,
  socialSignUpData,
} from "../src/domain/signup.ts";
import { appConfig, T0 } from "./helpers.ts";

test("Better Auth が自分で会員を作る経路（メールのコード、LINE・Google のコールバックなど）は、すべて止めて登録の途中に回す", () => {
  for (const method of ["email-otp", "oauth", "magic-link", "anonymous"]) {
    assert.deepEqual(signUpGate({ action: "create-user", method }), { error: SIGNUP_REQUIRED }, method);
  }
});

test("登録の完了の処理は会員を作れる", () => {
  assert.equal(signUpGate({ action: "create-user", method: SIGNUP_METHOD }), undefined);
});

test("すでにいる会員へのログイン方法の追加と、ログインは止めない", () => {
  assert.equal(signUpGate({ action: "link-account", method: "oauth" }), undefined);
  assert.equal(signUpGate({ action: "sign-in", method: "oauth" }), undefined);
});

test("登録の途中の情報は 1 時間で無効になる", () => {
  const now = new Date("2026-12-13T09:00:00.000Z");
  assert.deepEqual(signUpExpiresAt(now), new Date("2026-12-13T10:00:00.000Z"));
  assert.deepEqual(signUpMarkExpiresAt(now), new Date("2026-12-14T10:00:00.000Z"));
});

test("入力を直して送り直したとき、前のコードを送ってから 4 分以内なら送り直さない（docs/rules.md「会員登録の流れ」）", () => {
  const MIN = 60_000;
  assert.equal(reusableAt(T0, T0 + 4 * MIN - 1), T0, "4 分たつ前は、前のコードを使ってもらう");
  assert.equal(reusableAt(T0, T0 + 4 * MIN), T0, "4 分ちょうどは 4 分以内なので、前のコードを使ってもらう");
  assert.equal(reusableAt(T0, T0 + 4 * MIN + 1), undefined, "4 分を過ぎたら送り直す");
  assert.equal(reusableAt(undefined, T0), undefined, "まだ送っていなければ送る");
});

test("登録の途中を指す Cookie は、HTTPS で公開しているときは __Host- を付ける", () => {
  assert.equal(signUpCookieName(appConfig({ secure: true })), "__Host-signup");
  assert.equal(signUpCookieName(appConfig({ secure: false })), "signup");
});

test("登録の途中を指す Cookie は、途中の情報より 1 日長く持つ（期限が過ぎたことを、ログイン画面で知らせるため）", () => {
  assert.equal(SIGNUP_TTL_SEC, 3600);
  assert.equal(SIGNUP_COOKIE_MAX_AGE_SEC, 3600 + 86400);
});

const GOOGLE_PROFILE = { sub: "g-1", family_name: " 高橋 ", given_name: "花子", email: "hanako@gmail.com" };

test("Google から戻ったとき: 確かめた識別子と、メールアドレス・お名前の下書きを持つ", () => {
  assert.deepEqual(
    socialSignUpData({
      providerId: "google",
      accountId: "g-1",
      email: "Hanako@Gmail.com",
      profile: GOOGLE_PROFILE,
    }),
    {
      data: {
        account: { providerId: "google", accountId: "g-1" },
        draftEmail: "hanako@gmail.com",
        draft: { familyName: "高橋", givenName: "花子" },
      },
      picture: null,
    },
  );
});

test("不正なアドレス・内部用アドレスや LINE のメールは下書きにも使わない", () => {
  for (const [providerId, email] of [
    ["google", "invalid"],
    ["google", "test@noemail.invalid"],
    ["line", "taro@example.jp"],
  ] as const) {
    const data = socialSignUpData({ providerId, accountId: "1", email, profile: {} });
    assert.deepEqual(data, { data: { account: { providerId, accountId: "1" } }, picture: null });
  }
});

test("LINE から戻ったとき: 識別子とユーザーネームを持つ（内部用のアドレスは使わず、表示名は下書きにしない）", () => {
  assert.deepEqual(
    socialSignUpData({
      providerId: "line",
      accountId: "U123",
      email: "line-U123@noemail.invalid",
      profile: { sub: "U123", name: "たろう" },
    }),
    { data: { username: "たろう", account: { providerId: "line", accountId: "U123" } }, picture: null },
  );
});

test("LINE・Google の画像の URL は、取り込める配信元のときだけ返し、登録の途中の情報には入れない", () => {
  const google = (picture: unknown) =>
    socialSignUpData({
      providerId: "google",
      accountId: "g-1",
      email: "hanako@gmail.com",
      profile: { ...GOOGLE_PROFILE, picture },
    })?.picture;
  assert.equal(google("https://lh3.googleusercontent.com/a/x=s96-c"), "https://lh3.googleusercontent.com/a/x=s96-c");
  assert.equal(google("https://evil.example/a.png"), null);
  assert.equal(google(undefined), null);
  const line = socialSignUpData({
    providerId: "line",
    accountId: "U123",
    email: "",
    profile: { sub: "U123", picture: "https://profile.line-scdn.net/0hAb" },
  });
  assert.deepEqual(line, {
    data: { account: { providerId: "line", accountId: "U123" } },
    picture: "https://profile.line-scdn.net/0hAb",
  });
});

test("受け付けない形のお名前は下書きにしない。LINE・Google 以外と、識別子が空のときは登録の途中にしない", () => {
  const data = socialSignUpData({
    providerId: "google",
    accountId: "g-1",
    email: "hanako@gmail.com",
    profile: { family_name: "<b>", given_name: "花子" },
  });
  assert.deepEqual(data, {
    data: { account: { providerId: "google", accountId: "g-1" }, draftEmail: "hanako@gmail.com" },
    picture: null,
  });
  const base = { email: "a@example.com", profile: {} };
  assert.equal(socialSignUpData({ ...base, providerId: "github", accountId: "1" }), null);
  assert.equal(socialSignUpData({ ...base, providerId: "google", accountId: "" }), null);
});

test("止めた理由の code は、空でなく、どれも違う（画面は code で行き先を分ける）", () => {
  const codes = [SIGNUP_REQUIRED, SIGNUP_EMAIL_TAKEN, SIGNUP_PHONE_TAKEN, SIGNUP_ACCOUNT_TAKEN, SIGNUP_METHOD];
  assert.ok(codes.every(Boolean), codes.join("、"));
  assert.equal(new Set(codes).size, codes.length);
});

test("D1 に置いた登録の途中の情報は、すべての項目を読み戻せ、形の違うものは受け付けない", () => {
  const data = {
    email: "taro@example.jp",
    draftEmail: "initial@example.jp",
    account: { providerId: "google", accountId: "g-123" },
    draft: { familyName: "高橋", givenName: "花子" },
    draftIcon: "a".repeat(43),
    socialIcon: true,
    entered: {
      familyName: "高橋",
      givenName: "花子",
      familyNameKana: "タカハシ",
      givenNameKana: "ハナコ",
      email: "hanako@example.jp",
      phoneNumber: "09011112222",
      sentAt: T0,
      notified: false,
    },
  };
  assert.deepEqual(signUpDataSchema.safeParse(data), { success: true, data });
  assert.deepEqual(signUpDataSchema.parse({}), {}, "どの項目も無くてよい");
  for (const bad of [
    { account: {} },
    { account: { providerId: "google", accountId: "" } },
    { account: { providerId: "github", accountId: "1" } },
    { draft: {} },
    { entered: {} },
    { socialIcon: false },
    { draftIcon: "!" + "b".repeat(43) },
    { draftIcon: "b".repeat(43) + "!" },
    { draftIcon: "b".repeat(42) },
  ]) {
    assert.equal(signUpDataSchema.safeParse(bad).success, false, JSON.stringify(bad));
  }
});

test("Google のメールアドレスは前後の空白を除く。LINE が姓・名を返しても下書きにしない", () => {
  const base = { accountId: "1", profile: GOOGLE_PROFILE };
  assert.deepEqual(socialSignUpData({ ...base, providerId: "google", email: " Hanako@Gmail.com " }), {
    data: {
      account: { providerId: "google", accountId: "1" },
      draftEmail: "hanako@gmail.com",
      draft: { familyName: "高橋", givenName: "花子" },
    },
    picture: null,
  });
  assert.deepEqual(socialSignUpData({ ...base, providerId: "line", email: "" }), {
    data: { account: { providerId: "line", accountId: "1" } },
    picture: null,
  });
});

test("LINE だけ表示名を整え、使える先頭30文字まで取り込む", () => {
  const data = (providerId: string, name: unknown) =>
    socialSignUpData({ providerId, accountId: "1", email: "", profile: { name } })?.data;
  const line = { providerId: "line", accountId: "1" };
  assert.deepEqual(data("line", " <猫>　 \n\u202e" + "🐈".repeat(30)), {
    account: line,
    username: "猫 " + "🐈".repeat(28),
  });
  for (const value of [undefined, 123, "<>\t", "\u200d"]) assert.deepEqual(data("line", value), { account: line });
  assert.deepEqual(data("google", "本名"), { account: { ...line, providerId: "google" } });
});

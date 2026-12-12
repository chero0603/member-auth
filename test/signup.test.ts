// 新規登録の途中（README「会員は、必須の情報がそろって確かめられた時点で作る」）。会員の作成を止める判定と、途中の情報の期限
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  SIGNUP_COOKIE_MAX_AGE_SEC,
  SIGNUP_METHOD,
  SIGNUP_REQUIRED,
  SIGNUP_TTL_SEC,
  signUpCookieName,
  signUpExpiresAt,
  signUpGate,
} from "../src/domain/signup.ts";
import { appConfig } from "./helpers.ts";

test("メールのコードでのログインからは会員を作らず、登録の途中に回す", () => {
  assert.deepEqual(signUpGate({ action: "create-user", method: "email-otp" }), { error: SIGNUP_REQUIRED });
});

test("登録の完了の処理は会員を作れる", () => {
  assert.equal(signUpGate({ action: "create-user", method: SIGNUP_METHOD }), undefined);
});

test("すでにいる会員へのログイン方法の追加と、ログインは止めない", () => {
  assert.equal(signUpGate({ action: "link-account", method: "oauth" }), undefined);
  assert.equal(signUpGate({ action: "sign-in", method: "oauth" }), undefined);
});

test("LINE・Google での新規登録は、ここでは止めない（#93 で登録の途中に回す）", () => {
  assert.equal(signUpGate({ action: "create-user", method: "oauth" }), undefined);
});

test("登録の途中の情報は 1 時間で無効になる", () => {
  const now = new Date("2026-12-13T09:00:00.000Z");
  assert.equal(signUpExpiresAt(now).toISOString(), "2026-12-13T10:00:00.000Z");
});

test("登録の途中を指す Cookie は、HTTPS で公開しているときは __Host- を付ける", () => {
  assert.equal(signUpCookieName(appConfig({ secure: true })), "__Host-signup");
  assert.equal(signUpCookieName(appConfig({ secure: false })), "signup");
});

test("登録の途中を指す Cookie は、途中の情報より 1 日長く持つ（期限が過ぎたことを、ログイン画面で知らせるため）", () => {
  assert.equal(SIGNUP_TTL_SEC, 3600);
  assert.equal(SIGNUP_COOKIE_MAX_AGE_SEC, 3600 + 86400);
});

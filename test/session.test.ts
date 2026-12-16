import assert from "node:assert/strict";
import { decision as test } from "./decision.ts";
import { deviceCookieName, isFresh } from "../src/domain/session.ts";
import { appConfig, T0 } from "./helpers.ts";

test("10分ルール: ログインから 10 分未満なら重要な操作を受け付け、10 分たったら本人確認を求める", () => {
  assert.equal(isFresh(new Date(T0 - 599_999), T0), true);
  assert.equal(isFresh(new Date(T0 - 600_000), T0), false);
  assert.equal(isFresh(new Date(T0 - 599_999).toISOString(), T0), true, "D1 から読んだ文字列の日時も扱える");
});

test("HTTPS で公開しているときは、端末の識別 Cookie に __Host- を付ける", () => {
  assert.equal(deviceCookieName(appConfig({ secure: true })), "__Host-mdev");
  assert.equal(deviceCookieName(appConfig({ secure: false })), "mdev");
});

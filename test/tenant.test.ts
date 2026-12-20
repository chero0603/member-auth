// 事業者とスタッフの判定（src/domain/tenant.ts）
import assert from "node:assert/strict";
import { canOpenTenant, invitationState } from "../src/domain/tenant.ts";
import { decision as test } from "./decision.ts";
import { T0 } from "./helpers.ts";

test("招待は期限まで参加待ちで、期限を過ぎると切れる。参加済み・取り消し済みは期限によらない", () => {
  const cases = [
    ["pending", T0 + 1, "pending"],
    ["pending", T0, "expired"],
    ["accepted", T0 + 1, "accepted"],
    ["canceled", T0 + 1, "canceled"],
    ["rejected", T0 + 1, "canceled"],
  ] as const;
  for (const [status, expiresAt, state] of cases)
    assert.equal(invitationState({ status, expiresAt: new Date(expiresAt) }, T0), state, `${status} ${expiresAt}`);
});

test("事業者の画面を使えるのは、所属していて、事業者が停止されていないときだけ", () => {
  assert.equal(canOpenTenant({ disabledAt: null }), true);
  assert.equal(canOpenTenant({ disabledAt: new Date(T0) }), false);
  assert.equal(canOpenTenant(null), false);
});

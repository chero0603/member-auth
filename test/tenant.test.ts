// 事業者とスタッフの判定（src/domain/tenant.ts）
import assert from "node:assert/strict";
import {
  canChangeStaff,
  canManageStaff,
  canOpenTenant,
  invitableRoles,
  invitationState,
} from "../src/domain/tenant.ts";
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

test("スタッフを扱えるのは、代表者はすべて、管理者は代表者以外。担当者は扱えない", () => {
  const cases = [
    ["owner", "owner", true],
    ["owner", "admin", true],
    ["owner", "member", true],
    ["admin", "owner", false],
    ["admin", "admin", true],
    ["admin", "member", true],
    ["member", "owner", false],
    ["member", "admin", false],
    ["member", "member", false],
  ] as const;
  for (const [actor, target, allowed] of cases)
    assert.equal(canManageStaff(actor, target), allowed, `${actor} → ${target}`);
  assert.deepEqual(invitableRoles("owner"), ["owner", "admin", "member"]);
  assert.deepEqual(invitableRoles("admin"), ["admin", "member"], "管理者は誰も代表者にできない");
  assert.deepEqual(invitableRoles("member"), []);
});

test("役割の変更と解除: 扱えない相手・役割は変えられず、同じ役割には変えない。最後の代表者は、解除も変更もできない", () => {
  const cases = [
    // [操作する人, 相手, 変更先（null は解除）, 代表者の数, できるか]
    ["owner", "member", "admin", 1, true],
    ["owner", "member", "owner", 1, true],
    ["owner", "member", null, 1, true],
    ["owner", "member", "member", 1, false],
    ["owner", "owner", "admin", 2, true],
    ["owner", "owner", null, 2, true],
    ["owner", "owner", "admin", 1, false],
    ["owner", "owner", null, 1, false],
    ["admin", "member", "admin", 1, true],
    ["admin", "admin", null, 1, true],
    ["admin", "member", "owner", 1, false],
    ["admin", "owner", "admin", 2, false],
    ["admin", "owner", null, 2, false],
    ["member", "member", null, 1, false],
    ["member", "member", "admin", 1, false],
  ] as const;
  for (const [actor, target, to, owners, allowed] of cases)
    assert.equal(
      canChangeStaff(actor, target, to, owners),
      allowed,
      `${actor} ${target} → ${to}（代表者 ${owners} 人）`,
    );
});

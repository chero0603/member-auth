// サービス管理者の判定（src/domain/admin.ts）
import assert from "node:assert/strict";
import { adminStatus, adminStep, canSignInAsAdmin } from "../src/domain/admin.ts";
import { decision as test } from "./decision.ts";
import { T0 } from "./helpers.ts";

const NOW = new Date(T0);
const DAY = 24 * 60 * 60 * 1000;
const MINUTE = 60_000;
const account = { emailVerified: false, inviteExpiresAt: null, disabledAt: null };

test("管理者の状態: 招待は期限まで、参加後は期限に関わらず有効、停止が最優先", () => {
  const cases = [
    [{ ...account, inviteExpiresAt: new Date(T0 + 1) }, "invited", true],
    [{ ...account, inviteExpiresAt: new Date(T0) }, "expired", false],
    [account, "expired", false],
    [{ ...account, emailVerified: true, inviteExpiresAt: new Date(T0 - DAY) }, "active", true],
    [{ ...account, emailVerified: true, disabledAt: NOW }, "disabled", false],
  ] as const;
  for (const [admin, status, allowed] of cases) {
    assert.equal(adminStatus(admin, T0), status);
    assert.equal(canSignInAsAdmin(admin, T0), allowed, status);
  }
  assert.equal(canSignInAsAdmin(null, T0), false);
});

test("管理の操作に進めるのは、パスキーでのログインだけ。コードだけのログインは 10 分で無効", () => {
  const at = (ago: number, passkeyId: string | null, disabledAt: Date | null = null) => ({
    user: { disabledAt },
    session: { createdAt: new Date(T0 - ago), passkeyId },
  });
  assert.equal(adminStep(null, T0), "login");
  assert.equal(adminStep(at(0, null), T0), "passkey");
  assert.equal(adminStep(at(10 * MINUTE, null), T0), "login");
  assert.equal(adminStep(at(60 * MINUTE, "p"), T0), "ready");
  assert.equal(adminStep(at(0, "p", NOW), T0), "login");
});

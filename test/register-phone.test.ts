// 電話番号の登録・変更（docs/rules.md「ほかの会員が登録している電話番号は受け付けない」）
import assert from "node:assert/strict";
import { type DecisionContext, decision as test } from "./decision.ts";
import type { Member } from "../src/domain/member.ts";
import { registerPhone } from "../src/usecases/register-phone.ts";
import { member, T0 } from "./helpers.ts";

const PHONE = "09012345678";

/** 電話番号の記録（src/infra/db/users.ts）の代わり */
function setup(t: DecisionContext, owners: Record<string, string> = {}) {
  t.mock.timers.enable({ apis: ["Date"], now: T0 });
  const phones = new Map(Object.entries(owners));
  const deps = {
    users: {
      savePhone: async (userId: string, phone: string, now: Date) => {
        assert.equal(now.getTime(), T0);
        const owner = phones.get(phone);
        if (owner !== undefined && owner !== userId) return false;
        for (const [registeredPhone, id] of phones) if (id === userId) phones.delete(registeredPhone);
        phones.set(phone, userId);
        return true;
      },
    },
  };
  return { deps, ownerOf: (phone: string) => phones.get(phone) };
}

const run = (s: ReturnType<typeof setup>, user: Member) => registerPhone(s.deps, user, PHONE);

test("初めての電話番号を会員に記録する", async (t) => {
  const s = setup(t);
  assert.equal(await run(s, member({ phoneNumber: null })), "saved");
  assert.equal(s.ownerOf(PHONE), "u1");
});

test("自分の電話番号を変更すると、前の番号を外す", async (t) => {
  const s = setup(t, { "09011112222": "u1" });
  assert.equal(await run(s, member()), "saved");
  assert.equal(s.ownerOf(PHONE), "u1");
  assert.equal(s.ownerOf("09011112222"), undefined);
});

test("ほかの会員が登録している番号は受け付けず、どちらの会員の番号も変えない", async (t) => {
  const s = setup(t, { [PHONE]: "u2", "09011112222": "u1" });
  assert.equal(await run(s, member()), "taken");
  assert.equal(s.ownerOf(PHONE), "u2");
  assert.equal(s.ownerOf("09011112222"), "u1");
});

// 電話番号の登録（docs/rules.md「ほかの会員が登録している電話番号は受け付けない」）
import assert from "node:assert/strict";
import { type DecisionContext, decision as test } from "./decision.ts";
import type { AppConfig } from "../src/config.ts";
import type { Mail } from "../src/domain/mail.ts";
import type { Member } from "../src/domain/member.ts";
import { notifyPhoneChange, registerPhone } from "../src/usecases/register-phone.ts";
import { appConfig, member, PLACEHOLDER_EMAIL, T0 } from "./helpers.ts";

const PHONE = "09012345678";

/** 電話番号の記録（src/infra/db/users.ts）の代わり */
function setup(t: DecisionContext, owners: Record<string, string> = {}) {
  t.mock.timers.enable({ apis: ["Date"], now: T0 });
  const phones = new Map(Object.entries(owners));
  const deps = {
    users: {
      savePhone: async (userId: string, phone: string, now: Date) => {
        assert.equal(now.getTime(), T0);
        if (phones.has(phone) || [...phones.values()].includes(userId)) return false;
        phones.set(phone, userId);
        return true;
      },
      phoneTaken: async (phone: string, userId: string) => (phones.get(phone) ?? userId) !== userId,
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

test("保存するまでに、同じ会員の番号がほかのタブで登録されていれば、変えない", async (t) => {
  const s = setup(t, { "09011112222": "u1" });
  assert.equal(await run(s, member({ phoneNumber: null })), "registered");
  assert.equal(s.ownerOf(PHONE), undefined);
  assert.equal(s.ownerOf("09011112222"), "u1");
  t.mock.timers.reset();
  const same = setup(t, { [PHONE]: "u1" });
  assert.equal(await run(same, member({ phoneNumber: null })), "registered");
});

test("ほかの会員が登録している番号は受け付けず、持ち主を変えない", async (t) => {
  const s = setup(t, { [PHONE]: "u2" });
  assert.equal(await run(s, member({ phoneNumber: null })), "taken");
  assert.equal(s.ownerOf(PHONE), "u2");
});

test("確認済みメールアドレスでログインできる会員の電話番号変更を通知する", () => {
  const sent: { mail: Mail; what: string }[] = [];
  const notify = (mail: Mail, what: string) => {
    sent.push({ mail, what });
  };
  notifyPhoneChange({ config: appConfig(), notify }, member(), new Date(T0));

  assert.equal(sent.length, 1);
  const notice = sent[0];
  assert.ok(notice);
  assert.equal(notice.what, "会員情報の変更通知");
  assert.equal(notice.mail.to, "taro@example.jp");
  assert.equal(notice.mail.subject, "【テスト会員】会員情報を変更しました");
  assert.match(notice.mail.text, /2026年12月11日 09:00（日本時間）/);
  assert.match(notice.mail.text, /電話番号/);
});

test("メールでログインできない会員には電話番号変更通知を送らない", () => {
  const cases: { config: AppConfig; user: Member }[] = [
    { config: appConfig(), user: member({ emailVerified: false }) },
    { config: appConfig(), user: member({ email: PLACEHOLDER_EMAIL }) },
    { config: appConfig({ mail: { transport: "off" } }), user: member() },
  ];

  for (const { config, user } of cases) {
    const sent: Mail[] = [];
    notifyPhoneChange(
      {
        config,
        notify: (mail) => {
          sent.push(mail);
        },
      },
      user,
      new Date(T0),
    );
    assert.deepEqual(sent, []);
  }
});

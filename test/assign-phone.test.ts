// 電話番号の付け替え（README「ほかの会員が登録している電話番号は、SMS を受け取れた人に付け替える」）。
// 会員の記録（D1）とメールの送信を差し替える
import assert from "node:assert/strict";
import { type TestContext, test } from "node:test";
import type { AppConfig } from "../src/config.ts";
import type { Mail } from "../src/domain/mail.ts";
import type { Member, PhoneOwner } from "../src/domain/member.ts";
import { assignPhone } from "../src/usecases/assign-phone.ts";
import { appConfig, member, PLACEHOLDER_EMAIL, T0 } from "./helpers.ts";

const PHONE = "+819012345678";

/** 会員の電話番号の記録（src/infra/db/users.ts）の代わり。電話番号 → 登録している会員 */
function setup(t: TestContext, owners: Record<string, PhoneOwner> = {}, config: AppConfig = appConfig()) {
  t.mock.timers.enable({ apis: ["Date"], now: T0 });
  const phones = new Map(Object.entries(owners));
  const sent: Mail[] = [];
  const deps = {
    config,
    users: {
      otherPhoneOwner: async (phone: string, userId: string) => {
        const owner = phones.get(phone);
        return owner && owner.id !== userId ? owner : null;
      },
      assignPhone: async (userId: string, phone: string, now: Date) => {
        assert.equal(now.getTime(), T0);
        phones.set(phone, { id: userId, email: "", emailVerified: false });
      },
    },
    notify: (mail: Mail) => {
      sent.push(mail);
    },
  };
  return { deps, sent, ownerOf: (phone: string) => phones.get(phone)?.id };
}

const run = (s: ReturnType<typeof setup>, user: Member) => assignPhone(s.deps, user, PHONE);

test("初めて登録した電話番号を記録し、本人に日時と伏せた番号を知らせる", async (t) => {
  const s = setup(t);
  await run(s, member({ phoneNumber: null, phoneNumberVerified: null }));
  assert.equal(s.ownerOf(PHONE), "u1");
  assert.equal(s.sent.length, 1);
  const [mail] = s.sent;
  assert.equal(mail?.to, "taro@example.jp");
  assert.match(mail?.subject ?? "", /電話番号を登録しました/);
  assert.match(mail?.text ?? "", /日時：2026年12月11日 09:00（日本時間）/);
  assert.match(mail?.text ?? "", /090-\*{4}-5678/);
  assert.doesNotMatch(mail?.text ?? "", /1234|\+81/, "番号をそのまま書かない");
});

test("登録済みの番号を変えたときは「変更しました」と知らせる", async (t) => {
  const s = setup(t);
  await run(s, member({ phoneNumber: "+819011112222" }));
  assert.match(s.sent[0]?.subject ?? "", /電話番号を変更しました/);
});

test("ほかの会員が登録している番号は、その会員から外して付け替え、その会員にも知らせる", async (t) => {
  const s = setup(t, { [PHONE]: { id: "u2", email: "prev@example.jp", emailVerified: true } });
  await run(s, member());
  assert.equal(s.ownerOf(PHONE), "u1");
  assert.deepEqual(
    s.sent.map((m) => [m.to, m.subject]),
    [
      ["taro@example.jp", "【テスト会員】電話番号を変更しました"],
      ["prev@example.jp", "【テスト会員】登録していた電話番号を解除しました"],
    ],
  );
  assert.match(s.sent[1]?.text ?? "", /090-\*{4}-5678/);
});

for (const [label, prev] of [
  ["未確認", { id: "u2", email: "prev@example.jp", emailVerified: false }],
  ["内部用アドレス", { id: "u2", email: PLACEHOLDER_EMAIL, emailVerified: true }],
] as const) {
  test(`前の持ち主のメールアドレスが${label}なら、付け替えるが、前の持ち主には送らない`, async (t) => {
    const s = setup(t, { [PHONE]: prev });
    await run(s, member());
    assert.equal(s.ownerOf(PHONE), "u1");
    assert.deepEqual(
      s.sent.map((m) => m.to),
      ["taro@example.jp"],
    );
  });
}

test("本人がメールのコードでログインできない（LINE の内部用アドレス）なら、本人には送らない", async (t) => {
  const s = setup(t, { [PHONE]: { id: "u2", email: "prev@example.jp", emailVerified: true } });
  await run(s, member({ email: PLACEHOLDER_EMAIL }));
  assert.deepEqual(
    s.sent.map((m) => m.to),
    ["prev@example.jp"],
  );
});

test("メールの送信方法が無い環境では、付け替えだけを行い、だれにも送らない", async (t) => {
  const s = setup(
    t,
    { [PHONE]: { id: "u2", email: "prev@example.jp", emailVerified: true } },
    appConfig({ mail: { transport: "off" } }),
  );
  await run(s, member());
  assert.equal(s.ownerOf(PHONE), "u1");
  assert.equal(s.sent.length, 0);
});

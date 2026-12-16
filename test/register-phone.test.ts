// 電話番号の登録・変更（docs/rules.md「ほかの会員が登録している電話番号は受け付けない」）。
// 会員の記録（D1）とメールの送信を差し替える
import assert from "node:assert/strict";
import { type DecisionContext, decision as test } from "./decision.ts";
import type { AppConfig } from "../src/config.ts";
import type { Mail } from "../src/domain/mail.ts";
import type { Member } from "../src/domain/member.ts";
import { registerPhone } from "../src/usecases/register-phone.ts";
import { appConfig, member, PLACEHOLDER_EMAIL, T0 } from "./helpers.ts";

const PHONE = "09012345678";

/** 会員の電話番号の記録（src/infra/db/users.ts）の代わり。電話番号 → 登録している会員の ID（一意） */
function setup(t: DecisionContext, owners: Record<string, string> = {}, config: AppConfig = appConfig()) {
  t.mock.timers.enable({ apis: ["Date"], now: T0 });
  const phones = new Map(Object.entries(owners));
  const sent: Mail[] = [];
  const deps = {
    config,
    users: {
      savePhone: async (userId: string, phone: string, now: Date) => {
        assert.equal(now.getTime(), T0);
        const owner = phones.get(phone);
        if (owner !== undefined && owner !== userId) return false;
        for (const [p, id] of phones) if (id === userId) phones.delete(p);
        phones.set(phone, userId);
        return true;
      },
    },
    notify: (mail: Mail, what: string) => {
      assert.equal(what, "電話番号の変更通知", "送れなかったときにログに出す名前");
      sent.push(mail);
    },
  };
  return { deps, sent, ownerOf: (phone: string) => phones.get(phone) };
}

const run = (s: ReturnType<typeof setup>, user: Member) => registerPhone(s.deps, user, PHONE);

test("初めて登録した電話番号を記録し、本人に日時と伏せた番号を知らせる", async (t) => {
  const s = setup(t);
  assert.equal(await run(s, member({ phoneNumber: null })), "saved");
  assert.equal(s.ownerOf(PHONE), "u1");
  assert.equal(s.sent.length, 1);
  const [mail] = s.sent;
  assert.equal(mail?.to, "taro@example.jp");
  assert.match(mail?.subject ?? "", /電話番号を登録しました/);
  assert.match(mail?.text ?? "", /日時：2026年12月11日 09:00（日本時間）/);
  assert.match(mail?.text ?? "", /電話番号：090\*{4}5678/);
  assert.doesNotMatch(mail?.text ?? "", /1234/, "番号をそのまま書かない");
});

test("登録済みの番号を変えたときは「変更しました」と知らせる", async (t) => {
  const s = setup(t, { "09011112222": "u1" });
  assert.equal(await run(s, member()), "saved");
  assert.equal(s.ownerOf(PHONE), "u1");
  assert.equal(s.ownerOf("09011112222"), undefined, "前の番号は外れる");
  assert.match(s.sent[0]?.subject ?? "", /電話番号を変更しました/);
});

test("ほかの会員が登録している番号は受け付けず、どちらの会員の番号も変えず、だれにも知らせない", async (t) => {
  const s = setup(t, { [PHONE]: "u2", "09011112222": "u1" });
  assert.equal(await run(s, member()), "taken");
  assert.equal(s.ownerOf(PHONE), "u2");
  assert.equal(s.ownerOf("09011112222"), "u1");
  assert.equal(s.sent.length, 0);
});

test("本人がメールのコードでログインできない（LINE の内部用アドレス）なら、登録はするが知らせない", async (t) => {
  const s = setup(t);
  assert.equal(await run(s, member({ email: PLACEHOLDER_EMAIL, phoneNumber: null })), "saved");
  assert.equal(s.ownerOf(PHONE), "u1");
  assert.equal(s.sent.length, 0);
});

test("メールの送信方法が無い環境では、登録だけを行い、知らせない", async (t) => {
  const s = setup(t, {}, appConfig({ mail: { transport: "off" } }));
  assert.equal(await run(s, member()), "saved");
  assert.equal(s.ownerOf(PHONE), "u1");
  assert.equal(s.sent.length, 0);
});

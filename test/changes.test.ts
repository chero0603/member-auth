// マイページからの変更: メールアドレス・お客様情報と、電話番号の無い会員の登録（src/features/email-change・mypage・phone-change）
import assert from "node:assert/strict";
import { test } from "node:test";
import { addOther, lastCode, MINUTE, rows, saveCustomer, screen, signedIn, TARO, wrongCode } from "./flows.ts";
import { T0 } from "./helpers.ts";

const NEW = "new@example.jp";
const TAKEN_PHONE =
  "この電話番号は、ほかの会員情報で登録されています。ご自身の別の会員情報で登録した場合は、そちらでログインしてください。";
const RECENT =
  "少し前に送ったコードがまだ使えます。届いていなければ、再送ボタンが押せるようになってからお試しください。";

// ---------- メールアドレス ----------

test("メールアドレスの変更: 新しいアドレスに届いたコードで変え、前のアドレスに知らせる", async (t) => {
  const { app, tab } = await signedIn(t);
  const entry = await tab.get("/email/change");
  assert.deepEqual(
    [screen(entry).status, screen(entry).title, screen(entry).heading, screen(entry).actions],
    [200, "メールアドレスの登録・変更", "メールアドレスの登録・変更", ["/email/change コードを送る"]],
  );
  assert.match(entry.text, /src="\/assets\/form\.js"/);
  const sent = await tab.post("/email/change", { email: ` ${NEW.toUpperCase()} ` });
  assert.equal(sent.location, "/email/change/code");
  assert.equal(app.mails().at(-1)?.to, NEW);

  const res = await tab.get("/email/change/code");
  const page = screen(res);
  assert.deepEqual(
    [page.status, page.title, page.heading, page.wait, page.notices],
    [200, "確認コードの入力", "確認コードの入力", 30, []],
  );
  assert.deepEqual(page.actions, ["/email/change/verify 確認する", "/email/change/resend コードを再送する"]);
  assert.match(res.text, /<p>n[^<]*@example\.jp に6桁のコード/);
  assert.doesNotMatch(res.text, /new@example/);
  assert.match(res.text, /<a href="\/email\/change">戻る/);
  assert.match(res.text, /src="\/assets\/resend\.js"/);
  assert.match(res.text, /src="\/assets\/form\.js"/);

  const done = await tab.post("/email/change/verify", { otp: lastCode(app) });
  assert.equal(done.location, "/mypage?done=email");
  assert.deepEqual(rows(app, "user", "email", "emailVerified"), [[NEW, 1]]);
  assert.equal(tab.cookies.has("change_email"), false);
  await app.settle();
  const notices = app.mails().slice(-2);
  const previous = notices.find((mail) => mail.to === TARO);
  const completed = notices.find((mail) => mail.to === NEW);
  assert.match(previous?.text ?? "", /2026年12月11日 09:00/);
  assert.doesNotMatch(previous?.text ?? "", /new@example/);
  assert.equal(completed?.subject, "【テスト会員】会員情報を変更しました");
  assert.match(completed?.text ?? "", /「メールアドレス」/);
  assert.equal((await tab.get("/mypage")).status, 200);
});

test("メールアドレスの変更: 前のアドレスが確認済みでなければ、知らせない", async (t) => {
  const { app, tab } = await signedIn(t, { emailVerified: 0 });
  await tab.post("/email/change", { email: NEW });
  assert.equal((await tab.post("/email/change/verify", { otp: lastCode(app) })).location, "/mypage?done=email");
  await app.settle();
  assert.deepEqual(
    app.mails().map((mail) => mail.to),
    [NEW, NEW],
    "確認コードと変更完了を新しいアドレスへ送る",
  );
  assert.equal(app.mails().filter((mail) => mail.subject === "【テスト会員】会員情報を変更しました").length, 1);
});

test("メールアドレスの変更: 形の誤りと、今と同じアドレスは、送らずに知らせる", async (t) => {
  const { app, tab } = await signedIn(t, { email: "Taro@example.jp" });
  for (const [email, error] of [
    ["x", "メールアドレスは、taro@example.com のような形で入力してください。"],
    [TARO, "今と同じメールアドレスです。"],
  ] as const) {
    const page = screen(await tab.post("/email/change", { email }));
    assert.deepEqual([page.status, page.errors, page.values], [400, { email: error }, { email }]);
  }
  assert.deepEqual(app.mails(), []);
});

test("メールアドレスの変更: コードの誤り・再送・送信の上限", async (t) => {
  const { app, tab } = await signedIn(t);
  await tab.post("/email/change", { email: NEW });
  const short = screen(await tab.post("/email/change/verify", { otp: "12" }));
  assert.equal(short.status, 400);
  assert.match(short.errors["otp"] ?? "", /6桁/);
  assert.equal(short.values["otp"], "12");
  const wrong = screen(await tab.post("/email/change/verify", { otp: wrongCode(app) }));
  assert.deepEqual(
    [wrong.status, wrong.errors, wrong.values],
    [400, { otp: "コードが違います。もう一度入力してください。" }, { otp: wrongCode(app) }],
  );
  const early = screen(await tab.post("/email/change/resend"));
  assert.deepEqual([early.status, early.notices], [200, [`info: ${RECENT}`]]);
  for (const sec of [31, 92, 213, 334]) {
    t.mock.timers.setTime(T0 + sec * 1000);
    assert.deepEqual(screen(await tab.post("/email/change/resend")).notices, ["info: コードを再送しました。"]);
  }
  t.mock.timers.setTime(T0 + 8 * MINUTE);
  const resend = screen(await tab.post("/email/change/resend"));
  assert.equal(resend.status, 400);
  assert.match(resend.pageErrors.join(), /^送信回数の上限に達しました。/);
  const entry = screen(await tab.post("/email/change", { email: NEW }));
  assert.equal(entry.status, 400);
  assert.match(entry.errors["email"] ?? "", /^送信回数の上限に達しました。/);
  assert.equal(app.mails().length, 5);
});

test("メールアドレスの変更: コードを送れなければ、入力したアドレスを確かめてもらう", async (t) => {
  t.mock.method(console, "error", () => {});
  const { app, tab } = await signedIn(t);
  app.bindings.config.mail = { transport: "mailpit", url: "http://localhost:8025", from: "a@b.jp" };
  t.mock.method(globalThis, "fetch", async () => new Response("", { status: 500 }));
  const page = screen(await tab.post("/email/change", { email: NEW }));
  assert.deepEqual(
    [page.status, page.errors, page.values],
    [400, { email: "コードを送れませんでした。メールアドレスを確かめて、もう一度お試しください。" }, { email: NEW }],
  );
});

test("メールアドレスの変更: 前のアドレスへの知らせを送れなくても変更は済ませ、失敗をログに出す", async (t) => {
  const { app, tab } = await signedIn(t);
  await tab.post("/email/change", { email: NEW });
  const otp = lastCode(app);
  const errors = t.mock.method(console, "error", () => {});
  t.mock.method(console, "log", () => {
    throw new Error("送信の障害");
  });
  assert.equal((await tab.post("/email/change/verify", { otp })).location, "/mypage?done=email");
  await app.settle();
  assert.deepEqual(rows(app, "user", "email"), [[NEW]]);
  assert.equal(rows(app, "mailOutbox", "id").length, 2, "旧・新アドレスの通知を再試行できるよう残す");
  assert.equal(errors.mock.calls.length, 2);
  assert.match(String(errors.mock.calls[0]?.arguments[0]), /notification\.retry/);
  assert.match(String(errors.mock.calls[1]?.arguments[0]), /log\.summary.*"suppressed":1/);
  for (const call of errors.mock.calls) {
    assert.equal(call.arguments.length, 1);
    assert.doesNotMatch(String(call.arguments[0]), /送信の障害|@/);
  }
});

test("メールアドレスの変更: ほかの会員のアドレスには変えられない", async (t) => {
  const { app, tab } = await signedIn(t);
  await tab.post("/email/change", { email: NEW });
  const otp = lastCode(app);
  addOther(app, { email: NEW });
  const page = screen(await tab.post("/email/change/verify", { otp }));
  assert.deepEqual(
    [page.status, page.errors],
    [400, { otp: "このメールアドレスは、すでに別の会員情報で使われています。" }],
  );
  assert.deepEqual(rows(app, "user", "id", "email"), [
    ["u1", TARO],
    ["u2", NEW],
  ]);
});

test("メールアドレスの変更: 送り先が分からなければ入力へ、送れない設定ならマイページへ戻す", async (t) => {
  const { app, tab } = await signedIn(t);
  assert.equal((await tab.get("/email/change/code")).location, "/email/change");
  assert.equal((await tab.post("/email/change/resend")).location, "/email/change");
  assert.equal((await tab.post("/email/change/verify", { otp: "123456" })).location, "/email/change");
  app.bindings.config.mail = { transport: "off" };
  assert.equal((await tab.get("/email/change")).location, "/mypage");
  assert.equal((await tab.post("/email/change", { email: NEW })).location, "/mypage");
});

test("メールアドレスの変更: 途中で 10 分を過ぎたら、本人確認のあとに入力からやり直す", async (t) => {
  const { app, tab } = await signedIn(t);
  await tab.post("/email/change", { email: NEW });
  const otp = lastCode(app);
  t.mock.timers.setTime(T0 + 10 * MINUTE);
  for (const open of [
    () => tab.get("/email/change/code"),
    () => tab.post("/email/change/resend"),
    () => tab.post("/email/change/verify", { otp }),
  ]) {
    tab.cookies.delete("reauth_intent");
    assert.equal((await open()).location, "/reauth");
    assert.match((await tab.get("/reauth")).text, /<p>「メールアドレスの登録・変更」の前に/);
  }
  t.mock.timers.setTime(T0);
  assert.equal((await tab.get("/reauth/done")).location, "/email/change");
  assert.deepEqual(rows(app, "user", "email"), [[TARO]]);
});

// ---------- 電話番号の登録（運営が番号を外した会員だけ） ----------

test("電話番号の登録: 番号のある会員は、開いても送っても、番号を変えずにマイページへ移す", async (t) => {
  const { app, tab } = await signedIn(t);
  assert.equal((await tab.get("/phone/change")).location, "/mypage");
  assert.equal((await tab.post("/phone/change", { phone: "08055556666" })).location, "/mypage");
  t.mock.timers.tick(11 * MINUTE);
  assert.equal((await tab.post("/phone/change", { phone: "08055556666" })).location, "/mypage", "本人確認も求めない");
  assert.deepEqual(rows(app, "user", "phoneNumber"), [["09011112222"]]);
  await app.settle();
  assert.deepEqual(app.mails(), []);
});

test("電話番号の登録: 番号の無い会員には「戻る」を出さず、ログアウトを出す。書き方をそろえて登録し、メールで知らせ、マイページを使える", async (t) => {
  const { app, tab } = await signedIn(t, { phoneNumber: null });
  const res = await tab.get("/phone/change");
  assert.deepEqual(
    [screen(res).status, screen(res).title, screen(res).heading, screen(res).values],
    [200, "電話番号の登録", "電話番号の登録", { phone: "" }],
  );
  assert.match(res.text, /電話番号を登録すると、マイページを使えます。/);
  assert.match(res.text, /src="\/assets\/form\.js"/);
  assert.doesNotMatch(res.text, />戻る</);
  assert.deepEqual(screen(res).actions, ["/phone/change 登録する", "/logout ログアウト"]);
  assert.equal((await tab.post("/phone/change", { phone: "０８０-5555-6666" })).location, "/mypage?done=phone");
  assert.deepEqual(rows(app, "user", "phoneNumber"), [["08055556666"]]);
  assert.equal((await tab.get("/mypage?done=phone")).status, 200);
  await app.settle();
  assert.deepEqual(
    app.mails().map((m) => m.to),
    [TARO],
  );
});

test("電話番号の登録: メールアドレスが未確認の会員には、登録だけして、知らせのメールは送らない", async (t) => {
  const { app, tab } = await signedIn(t, { phoneNumber: null, emailVerified: 0 });
  assert.equal((await tab.post("/phone/change", { phone: "08055556666" })).location, "/mypage?done=phone");
  assert.deepEqual(rows(app, "user", "phoneNumber"), [["08055556666"]]);
  await app.settle();
  assert.deepEqual(app.mails(), []);
});

test("電話番号の登録: 番号の無い会員は、ログインから 10 分を過ぎても画面を開いてログアウトできる。登録には本人確認が要り、済むと登録の画面へ戻る", async (t) => {
  const { app, tab } = await signedIn(t, { phoneNumber: null });
  t.mock.timers.tick(11 * MINUTE);
  assert.equal((await tab.get("/mypage")).location, "/phone/change");
  assert.deepEqual(screen(await tab.get("/phone/change")).actions, ["/phone/change 登録する", "/logout ログアウト"]);
  assert.equal((await tab.post("/phone/change", { phone: "08055556666" })).location, "/reauth");
  assert.match((await tab.get("/reauth")).text, /<p>「電話番号の登録」の前に/);
  assert.deepEqual(rows(app, "user", "phoneNumber"), [[null]]);
  await tab.post("/reauth/email");
  assert.equal((await tab.post("/reauth/email/verify", { otp: lastCode(app) })).location, "/reauth/done");
  assert.equal((await tab.get("/reauth/done")).location, "/phone/change");
  assert.equal((await tab.post("/logout")).location, "/");
  for (const send of [tab.get, tab.post] as const)
    assert.equal((await send("/phone/change")).location, "/", "ログインしていなければログイン画面へ");
});

test("電話番号の登録: 2 つのタブから同時に送ったら、先の番号だけを登録し、後の方は番号・記録・通知を変えずにマイページへ移す", async (t) => {
  for (const first of ["08011112222", "08055556666"]) {
    t.mock.timers.reset();
    const { app, tab } = await signedIn(t, { phoneNumber: null });
    // 後の方が番号の有無を確かめたあと、保存する直前に、先の方の登録が済む
    app.hook.before = (sql) => {
      if (!sql.startsWith('UPDATE "user" SET "phoneNumber"')) return;
      app.hook.before = () => {};
      app.db.prepare('UPDATE "user" SET "phoneNumber" = ?').run(first);
    };
    assert.equal((await tab.post("/phone/change", { phone: "08055556666" })).location, "/mypage", first);
    assert.deepEqual(rows(app, "user", "phoneNumber"), [[first]]);
    assert.deepEqual(rows(app, "auditLog", "id"), []);
    await app.settle();
    assert.deepEqual(app.mails(), []);
  }
});

test("電話番号の登録: 形の誤り・ほかの会員の番号は、登録せずに知らせる", async (t) => {
  const { app, tab } = await signedIn(t, { phoneNumber: null });
  addOther(app);
  for (const [phone, shown, error] of [
    ["", "", "携帯電話番号を入力してください。"],
    ["090-3333-4444", "09033334444", TAKEN_PHONE],
  ] as const) {
    const page = screen(await tab.post("/phone/change", { phone }));
    assert.deepEqual([page.status, page.errors, page.values], [400, { phone: error }, { phone: shown }]);
  }
  const bad = screen(await tab.post("/phone/change", { phone: "03-1234-5678" }));
  assert.deepEqual([bad.status, bad.values], [400, { phone: "0312345678" }]);
  assert.notEqual(bad.errors["phone"], "");
  assert.deepEqual(rows(app, "user", "phoneNumber"), [[null], ["09033334444"]]);
});

test("電話番号の登録: ほかの会員のものかを確かめられる回数は、同じ IP アドレスから 1 時間に 30 回まで", async (t) => {
  const { app, tab } = await signedIn(t, { phoneNumber: null });
  addOther(app);
  for (let i = 0; i < 30; i++) {
    assert.equal(screen(await tab.post("/phone/change", { phone: "09033334444" })).errors["phone"], TAKEN_PHONE);
  }
  const page = screen(await tab.post("/phone/change", { phone: "090-5555-6666" }));
  assert.equal(page.status, 400);
  assert.match(page.errors["phone"] ?? "", /^確認の回数の上限に達しました。/);
  assert.deepEqual(page.values, { phone: "09055556666" });
  assert.deepEqual(rows(app, "user", "phoneNumber")[0], [null]);
});

// ---------- お客様情報（マイページの「編集」） ----------

test("お客様情報の変更: お名前・カナ・電話番号のどれかが誤っていれば、保存せずに欄ごとに知らせ、整えた値を戻す", async (t) => {
  const { app, tab } = await signedIn(t);
  const form = {
    familyName: " 佐藤 ",
    givenName: " 花子 ",
    familyNameKana: "さとう",
    givenNameKana: "ﾊﾅｺ",
    phone: "080-5555-6666",
  };
  const shown = {
    familyName: "佐藤",
    givenName: "花子",
    familyNameKana: "サトウ",
    givenNameKana: "ハナコ",
    phone: "08055556666",
  };
  for (const [field, message] of [
    ["familyName", "姓を入力してください。"],
    ["givenName", "名を入力してください。"],
    ["familyNameKana", "セイを入力してください。"],
    ["givenNameKana", "メイを入力してください。"],
    ["phone", "携帯電話番号を入力してください。"],
  ] as const) {
    const page = screen(await saveCustomer(tab, { ...form, [field]: "" }));
    assert.deepEqual([page.status, page.errors], [400, { [field]: message }]);
    assert.partialDeepStrictEqual(page.values, { ...shown, [field]: "" });
  }
  assert.deepEqual(rows(app, "user", "familyName", "phoneNumber"), [["山田", "09011112222"]]);
  assert.equal((await saveCustomer(tab, form)).location, "/mypage?done=customer#customer");
  assert.deepEqual(
    rows(app, "user", "name", "familyName", "givenName", "familyNameKana", "givenNameKana", "phoneNumber"),
    [["佐藤 花子", "佐藤", "花子", "サトウ", "ハナコ", "08055556666"]],
  );
});

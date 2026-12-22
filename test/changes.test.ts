// マイページからの変更: メールアドレス・電話番号・お名前（src/features/email-change・phone-change・profile）
import assert from "node:assert/strict";
import { test } from "node:test";
import { addOther, lastCode, MINUTE, rows, screen, signedIn, TARO, wrongCode } from "./flows.ts";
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
  const { app, tab } = await signedIn(t, { email: "line-x@noemail.invalid", emailVerified: 0 });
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

// ---------- 電話番号 ----------

test("電話番号の変更: 書き方をそろえて登録し、メールで知らせる", async (t) => {
  const { app, tab } = await signedIn(t);
  const res = await tab.get("/phone/change");
  assert.deepEqual(
    [screen(res).status, screen(res).title, screen(res).values],
    [200, "電話番号の登録・変更", { phone: "" }],
  );
  assert.match(res.text, /今の電話番号は 09011112222 です。/);
  assert.match(res.text, /<a href="\/mypage">戻る/);
  assert.deepEqual(screen(res).actions, ["/phone/change 変更する"]);
  assert.match(res.text, /src="\/assets\/form\.js"/);
  assert.equal((await tab.post("/phone/change", { phone: "０８０-5555-6666" })).location, "/mypage?done=phone");
  assert.deepEqual(rows(app, "user", "phoneNumber"), [["08055556666"]]);
  await app.settle();
  assert.deepEqual(
    app.mails().map((m) => m.to),
    [TARO],
  );
});

test("電話番号の登録: 番号の無い会員には「戻る」を出さず、ログアウトを出す。登録するとマイページを使える", async (t) => {
  const { app, tab } = await signedIn(t, { phoneNumber: null });
  const res = await tab.get("/phone/change");
  assert.match(res.text, /電話番号を登録すると、マイページを使えます。/);
  assert.doesNotMatch(res.text, /今の電話番号|>戻る</);
  assert.deepEqual(screen(res).actions, ["/phone/change 登録する", "/logout ログアウト"]);
  assert.equal((await tab.post("/phone/change", { phone: "080-5555-6666" })).location, "/mypage?done=phone");
  assert.deepEqual(rows(app, "user", "phoneNumber"), [["08055556666"]]);
  assert.equal((await tab.get("/mypage?done=phone")).status, 200);
});

test("電話番号の登録: 番号の無い会員は、ログインから 10 分を過ぎても画面を開いてログアウトできる。登録には本人確認が要る", async (t) => {
  const { app, tab } = await signedIn(t, { phoneNumber: null });
  t.mock.timers.tick(11 * MINUTE);
  assert.equal((await tab.get("/mypage")).location, "/phone/change");
  assert.deepEqual(screen(await tab.get("/phone/change")).actions, ["/phone/change 登録する", "/logout ログアウト"]);
  assert.equal((await tab.post("/phone/change", { phone: "08055556666" })).location, "/reauth");
  assert.deepEqual(rows(app, "user", "phoneNumber"), [[null]]);
  assert.equal((await tab.post("/logout")).location, "/");
  assert.equal((await tab.get("/phone/change")).location, "/", "ログインしていなければログイン画面へ");
});

test("電話番号の変更: 形の誤り・今と同じ番号・ほかの会員の番号は、登録せずに知らせる", async (t) => {
  const { app, tab } = await signedIn(t);
  addOther(app);
  for (const [phone, shown, error] of [
    ["", "", "携帯電話番号を入力してください。"],
    ["090-1111-2222", "09011112222", "今と同じ電話番号です。"],
    ["090-3333-4444", "09033334444", TAKEN_PHONE],
  ] as const) {
    const page = screen(await tab.post("/phone/change", { phone }));
    assert.deepEqual([page.status, page.errors, page.values], [400, { phone: error }, { phone: shown }]);
  }
  const bad = screen(await tab.post("/phone/change", { phone: "03-1234-5678" }));
  assert.deepEqual([bad.status, bad.values], [400, { phone: "0312345678" }]);
  assert.notEqual(bad.errors["phone"], "");
  assert.deepEqual(rows(app, "user", "phoneNumber"), [["09011112222"], ["09033334444"]]);
});

test("電話番号の変更: ほかの会員のものかを確かめられる回数は、同じ IP アドレスから 1 時間に 30 回まで", async (t) => {
  const { app, tab } = await signedIn(t);
  addOther(app);
  for (let i = 0; i < 30; i++) {
    assert.equal(screen(await tab.post("/phone/change", { phone: "09033334444" })).errors["phone"], TAKEN_PHONE);
  }
  const page = screen(await tab.post("/phone/change", { phone: "090-5555-6666" }));
  assert.equal(page.status, 400);
  assert.match(page.errors["phone"] ?? "", /^確認の回数の上限に達しました。/);
  assert.deepEqual(page.values, { phone: "09055556666" });
  assert.deepEqual(rows(app, "user", "phoneNumber")[0], ["09011112222"]);
});

// ---------- お名前 ----------

test("お名前の変更: 今の値を出し、書き方をそろえて保存する", async (t) => {
  const { app, tab } = await signedIn(t);
  const res = await tab.get("/profile");
  assert.deepEqual(
    [screen(res).title, screen(res).values],
    ["お名前の変更", { familyName: "山田", givenName: "太郎", familyNameKana: "ヤマダ", givenNameKana: "タロウ" }],
  );
  assert.match(res.text, /src="\/assets\/form\.js"/);
  assert.match(res.text, /<a href="\/mypage">戻る/);
  const form = { familyName: " 佐藤 ", givenName: "花子", familyNameKana: "さとう", givenNameKana: "ﾊﾅｺ" };
  assert.equal((await tab.post("/profile", form)).location, "/mypage?done=profile");
  assert.deepEqual(rows(app, "user", "name", "familyName", "givenName", "familyNameKana", "givenNameKana"), [
    ["佐藤 花子", "佐藤", "花子", "サトウ", "ハナコ"],
  ]);
});

test("お名前の変更: 4 つのどれかが誤っていれば、保存せずに欄ごとに知らせ、整えた値を戻す", async (t) => {
  const { app, tab } = await signedIn(t);
  const form = { familyName: " 佐藤 ", givenName: " 花子 ", familyNameKana: "さとう", givenNameKana: "はなこ" };
  const shown = { familyName: "佐藤", givenName: "花子", familyNameKana: "サトウ", givenNameKana: "ハナコ" };
  for (const [field, message] of [
    ["familyName", "姓を入力してください。"],
    ["givenName", "名を入力してください。"],
    ["familyNameKana", "セイを入力してください。"],
    ["givenNameKana", "メイを入力してください。"],
  ] as const) {
    const res = await tab.post("/profile", { ...form, [field]: "" });
    const page = screen(res);
    assert.deepEqual(
      [page.status, page.title, page.errors, page.values],
      [400, "お名前の変更", { [field]: message }, { ...shown, [field]: "" }],
    );
    assert.match(res.text, /src="\/assets\/form\.js"/);
    assert.match(res.text, /<a href="\/mypage">戻る/);
  }
  assert.deepEqual(rows(app, "user", "familyName"), [["山田"]]);
});

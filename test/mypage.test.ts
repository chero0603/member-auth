// マイページと、そこから開く操作（src/features/mypage・link・passkeys・account・api・help）
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import {
  addAccount,
  addMember,
  addOther,
  addPasskey,
  answerAs,
  comeBack,
  MINUTE,
  rows,
  screen,
  signedIn,
  signIn,
  table,
} from "./flows.ts";
import { T0 } from "./helpers.ts";
import { type App, startApp } from "./app.ts";

const DAY = 24 * 60 * MINUTE;
/** マイページの定義の一覧（お客様情報） */
const details = (html: string) =>
  table(
    [...html.matchAll(/<dt(?: class="customer-row")?>([^<\n]+).*?<\/dt><dd>(.*?)<\/dd>/gs)].map((m) => [
      m[1] ?? "",
      m[2] ?? "",
    ]),
  );
/** 一覧の行（ログイン方法・ログイン中の端末）の文字 */
const lines = (html: string) =>
  [...html.matchAll(/<li><div><strong>(.*?)<\/strong>(.*?)<\/div>/g)].map((m) =>
    `${m[1]} ${m[2]}`
      .replace(/<[^>]*>/g, " ")
      .replace(/\s+/g, " ")
      .trim(),
  );

/** 画面が本人確認を確かめた後、Better Auth が確かめる前に、10 分を過ぎるようにする */
function expireAfterCheck(t: TestContext, app: App) {
  let reads = 0;
  app.hook.before = (sql) => {
    if (/from "session"/i.test(sql) && ++reads === 2) t.mock.timers.setTime(T0 + 10 * MINUTE);
  };
}

test("マイページ: 登録の済んだ会員の情報・ログイン方法・この端末を出す", async (t) => {
  const { app, tab } = await signedIn(t);
  const res = await tab.get("/mypage");
  assert.match(res.text, /<h2>お客様情報<\/h2>/);
  assert.deepEqual(Object.keys(details(res.text)), [
    "お名前",
    "お名前（カナ）",
    "電話番号",
    "メールアドレス",
    "登録日",
  ]);
  assert.deepEqual(details(res.text), {
    お名前: "山田 太郎",
    "お名前（カナ）": "ヤマダ タロウ",
    メールアドレス: "taro@example.jp",
    電話番号: "09011112222",
    登録日: "2026年12月11日",
  });
  assert.match(res.text, /顔・指紋、LINE、Google のどれかも登録しておくと/);
  assert.deepEqual(lines(res.text).slice(0, 2), ["LINE 未登録", "Google 未登録"]);
  assert.equal(lines(res.text)[2], "不明な端末 この端末 最終利用 2026年12月11日 09:00");
  assert.deepEqual(screen(res).links, [
    "/mypage?cancel=1#public-profile キャンセル",
    "/mypage?edit=customer#customer 編集",
    "/email/change 変更",
    "/link/line 登録する",
    "/link/google 登録する",
    "/passkeys/add 顔・指紋でログインできるようにする",
  ]);
  assert.deepEqual(screen(res).actions, ["/mypage/public-profile 保存", "/logout ログアウト"]);
  assert.doesNotMatch(res.text, /新しい端末からのログイン/);
  assert.equal((await app.browser().get("/mypage")).location, "/");
});

test("マイページ: ほかのログイン方法があれば解除でき、勧めは出さない。止めている方法は、登録済みのときだけ出す", async (t) => {
  const { app, tab } = await signedIn(t);
  addAccount(app, "line");
  const both = await tab.get("/mypage");
  assert.deepEqual(lines(both.text).slice(0, 2), ["LINE 登録済み", "Google 未登録"]);
  assert.ok(screen(both).links.includes("/unlink/line 解除"));
  assert.match(both.text, /<a class="btn btn-small btn-danger-outline" href="\/unlink\/line">解除<\/a>/);
  assert.doesNotMatch(both.text, /も登録しておくと/);
  app.bindings.config.providers = { line: false, google: false };
  const off = await tab.get("/mypage");
  assert.deepEqual(lines(off.text).slice(0, 1), ["LINE 登録済み"]);
  assert.ok(screen(off).links.includes("/unlink/line 解除"), "メールアドレスが残るので外せる");
});

test("マイページ: 最後のログイン方法は解除できない。メールを送れない設定なら、メールアドレスの行を出さない", async (t) => {
  const { app, tab } = await signedIn(t, {}, { config: { mail: { transport: "off" } } });
  addAccount(app, "line");
  const res = await tab.get("/mypage");
  assert.equal(details(res.text)["メールアドレス"], "taro@example.jp");
  assert.doesNotMatch(res.text, /\/email\/change/);
  assert.deepEqual(lines(res.text).slice(0, 2), ["LINE 登録済み", "Google 未登録"]);
  assert.equal(
    lines(res.text).some((l) => l.startsWith("メールアドレス")),
    false,
  );
  assert.equal(
    screen(res).links.some((l) => l.startsWith("/unlink")),
    false,
  );
  // 画面を通さずに送っても外せない
  assert.equal((await tab.post("/unlink/line")).location, "/mypage");
  assert.equal(rows(app, "account", "id").length, 1);
});

test("マイページ: お名前は、ログインした方法の表示名ではなく、登録した姓と名を出す", async (t) => {
  const { tab } = await signedIn(t, { name: "LINE の名前" });
  const res = await tab.get("/mypage");
  assert.deepEqual([screen(res).title, screen(res).heading], ["マイページ", "マイページ"]);
  assert.equal(details(res.text)["お名前"], "山田 太郎");
});

test("マイページ: パスキー・ほかの端末・新しい端末の知らせを出し、ほかの端末をログアウトできる", async (t) => {
  const { app, tab } = await signedIn(t);
  addPasskey(app, "p1", { name: "会社のPC", backedUp: 0 });
  addPasskey(app, "p2", { name: null, createdAt: null });
  const add = app.db.prepare('INSERT INTO "knownDevice" VALUES (?, ?, ?, ?, ?, ?, ?)');
  const iso = (ms: number) => new Date(T0 + ms).toISOString();
  add.run("d1", "u1", "h1", "Windows・Chrome", iso(-DAY), iso(-DAY), iso(-7 * DAY + 1));
  add.run("d2", "u1", "h2", "古い端末", iso(-DAY), iso(-DAY), iso(-7 * DAY));
  app.db
    .prepare(
      'INSERT INTO "session" ("id", "expiresAt", "token", "createdAt", "updatedAt", "userId", "userAgent") VALUES (?, ?, ?, ?, ?, ?, ?)',
    )
    .run(
      "s2",
      iso(DAY),
      "other-token",
      iso(0),
      iso(0),
      "u1",
      "Mozilla/5.0 (Windows NT 10.0) Chrome/140.0 Safari/537.36",
    );
  const res = await tab.get("/mypage");
  const text = lines(res.text).join("\n");
  assert.match(text, /顔・指紋（パスキー） 会社のPC・2026年12月11日登録・この端末だけに保存\n/);
  assert.match(text, /顔・指紋（パスキー） パスキー・登録\n/);
  assert.doesNotMatch(res.text, /も登録しておくと/);
  assert.deepEqual(
    [...res.text.matchAll(/<li>([^<]*)　([^<]*)<\/li>/g)].map((m) => m[2]),
    ["Windows・Chrome"],
  );
  assert.match(res.text, /<li>2026年12月4日 09:00　/);
  assert.equal(res.text.match(/この端末<\/span>/g)?.length, 1);
  assert.deepEqual(screen(res).actions, [
    "/sessions/revoke-others ほかの端末をログアウト",
    "/mypage/public-profile 保存",
    "/sessions/revoke-others ほかの端末をログアウト",
    "/logout ログアウト",
  ]);
  assert.equal((await app.browser().post("/sessions/revoke-others")).location, "/");
  assert.equal(rows(app, "session", "id").length, 2);
  assert.equal((await tab.post("/sessions/revoke-others")).location, "/mypage?done=revoked");
  assert.equal(rows(app, "session", "id").length, 1);
});

test("マイページ: この端末の記録は、新しい端末として出さない", async (t) => {
  const { app, tab } = await signedIn(t);
  t.mock.timers.setTime(T0 + 2 * MINUTE);
  const other = app.browser();
  await signIn(app, other);
  await app.settle();
  app.db.prepare('UPDATE "knownDevice" SET "notifiedAt" = "firstSeenAt"').run();
  assert.doesNotMatch((await other.get("/mypage")).text, /新しい端末からのログイン/);
  assert.match((await tab.get("/mypage")).text, /新しい端末からのログイン/);
});

test("マイページの知らせと誤りの文", async (t) => {
  const { tab } = await signedIn(t);
  const shown = async (query: string) => screen(await tab.get(`/mypage?${query}`)).notices;
  for (const [code, text] of [
    ["linked", "ログイン方法を追加しました。"],
    ["unlinked", "ログイン方法を解除しました。"],
    ["passkey", "顔・指紋でログインできるようにしました。"],
    ["passkey-deleted", "パスキーを削除しました。"],
    ["email", "メールアドレスを登録しました。"],
    ["phone", "電話番号を登録しました。"],
    ["profile", "お名前を変更しました。"],
    [
      "registered",
      "会員登録が完了しました。「顔・指紋でログインできるようにする」を押すと、次回から簡単にログインできます。",
    ],
    ["revoked", "ほかの端末をログアウトしました。"],
  ]) {
    assert.deepEqual(await shown(`done=${code}`), [`info: ${text}`]);
  }
  assert.deepEqual(await shown("done=constructor"), []);
  assert.deepEqual(await shown("error="), []);
  assert.deepEqual(await shown("error=unable_to_link_account"), [
    "error: ログイン方法を追加できませんでした。もう一度お試しください。",
  ]);
});

test("ログイン方法の追加: 確かめの画面から LINE・Google の画面へ進み、戻ると追加される", async (t) => {
  const { app, tab } = await signedIn(t);
  for (const [provider, name] of [
    ["line", "LINE"],
    ["google", "Google"],
  ] as const) {
    const page = await tab.get(`/link/${provider}`);
    assert.deepEqual(
      { ...screen(page), status: page.status },
      {
        ...screen(page),
        status: 200,
        title: `${name}を登録する`,
        heading: `${name}を登録する`,
        actions: [`/link/${provider} ${name}の画面へ進む`],
      },
    );
    assert.match(page.text, new RegExp(`${name}の画面に移動します。登録すると、次回から${name}でもログインできます。`));
    answerAs(t, { sub: `${provider}-1`, name: "x", email: "taro@example.jp", email_verified: true });
    const start = await tab.post(`/link/${provider}`);
    assert.equal((await comeBack(tab, provider, start.location)).location, "/mypage?done=linked");
  }
  assert.deepEqual(rows(app, "account", "providerId", "userId"), [
    ["line", "u1"],
    ["google", "u1"],
  ]);
});

test("ログイン方法の追加: 止めている方法は始められない。始められなければ知らせ、途中でやめればマイページへ戻る", async (t) => {
  const { app, tab } = await signedIn(t);
  const start = await tab.post("/link/line");
  const state = new URL(start.location ?? "").searchParams.get("state");
  const back = await tab.get(`/api/auth/callback/line?error=access_denied&state=${state}`);
  assert.match(back.location ?? "", /^\/mypage\?error=access_denied/);
  app.bindings.secrets.line = undefined;
  assert.equal((await tab.post("/link/line")).location, "/mypage?error=unable_to_link_account");
  app.bindings.config.providers = { line: false, google: false };
  assert.equal((await tab.get("/link/line")).location, "/mypage");
  assert.equal((await tab.post("/link/line")).location, "/mypage");
});

test("ログイン方法の解除: 選んだ方だけを外す。登録していなければ何もしない", async (t) => {
  const { app, tab } = await signedIn(t);
  addAccount(app, "google");
  addAccount(app, "line");
  for (const [provider, name] of [
    ["line", "LINE"],
    ["google", "Google"],
  ] as const) {
    const page = await tab.get(`/unlink/${provider}`);
    assert.deepEqual([screen(page).title, screen(page).heading], [`${name}を解除する`, `${name}を解除する`]);
    assert.deepEqual(screen(page).actions, [`/unlink/${provider} 解除する`]);
    assert.match(page.text, /class="btn btn-danger"/);
    assert.match(
      page.text,
      new RegExp(`解除すると、${name}ではログインできなくなります。ほかの登録済みの方法でログインしてください。`),
    );
  }
  assert.equal((await tab.post("/unlink/line")).location, "/mypage?done=unlinked");
  assert.deepEqual(rows(app, "account", "providerId"), [["google"]]);
  assert.equal((await tab.post("/unlink/line")).location, "/mypage");
  assert.deepEqual(rows(app, "account", "providerId"), [["google"]]);
});

test("パスキーの登録の画面: この端末の名前を、パスキーの名前の案にする", async (t) => {
  const { tab } = await signedIn(t);
  tab.headers.set("user-agent", "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Version/18.0 Safari/604.1");
  const res = await tab.get("/passkeys/add");
  assert.equal(screen(res).title, "顔・指紋でログインできるようにする");
  assert.match(res.text, /data-name="iPhone[^"]*"/);
  assert.match(res.text, /src="\/assets\/passkey\.js"/);
});

test("パスキーの削除: 自分のパスキーだけを、確かめてから消す", async (t) => {
  const { app, tab } = await signedIn(t);
  addPasskey(app, "p_1-A", { name: "会社のPC" });
  addPasskey(app, "p2", { name: "" });
  addMember(app, { id: "u2", email: "jiro@example.jp", phoneNumber: "09033334444" });
  addPasskey(app, "p3", { userId: "u2" });
  const page = await tab.get("/passkeys/p_1-A/delete");
  assert.deepEqual([screen(page).title, screen(page).heading], ["パスキーを削除する", "パスキーを削除する"]);
  assert.deepEqual(screen(page).actions, ["/passkeys/p_1-A/delete 削除する"]);
  assert.match(page.text, /class="btn btn-danger"/);
  assert.match(
    page.text,
    /「会社のPC」を削除します。端末側に残ったパスキーも、スマホやパソコンの設定から削除してください。/,
  );
  assert.match((await tab.get("/passkeys/p2/delete")).text, /「パスキー」を削除します。/);
  assert.equal((await tab.get("/passkeys/p3/delete")).location, "/mypage");
  assert.equal((await tab.get("/passkeys/a.b/delete")).status, 404);
  assert.equal((await tab.post("/passkeys/a.b/delete")).status, 404);
  assert.equal((await tab.post("/passkeys/p_1-A/delete")).location, "/mypage?done=passkey-deleted");
  assert.deepEqual(rows(app, "passkey", "id"), [["p2"], ["p3"]]);
});

test("退会: 会員の情報をすべて消し、ログインと端末の Cookie も消す", async (t) => {
  const { app, tab } = await signedIn(t);
  addAccount(app, "line");
  addPasskey(app, "p1");
  tab.cookies.set("mdev", "device");
  const page = await tab.get("/account/delete");
  assert.deepEqual([screen(page).title, screen(page).heading], ["退会する", "退会する"]);
  assert.deepEqual(screen(page).actions, ["/account/delete 退会する"]);
  assert.match(page.text, /class="btn btn-danger"/);
  assert.match(
    page.text,
    /<p>退会すると、会員情報・登録したログイン方法・ログイン中の端末の記録をすべて削除します。<\/p>,?<p>削除した情報は元に戻せません。もう一度使うときは、新しく会員登録が必要です。<\/p>/,
  );
  assert.equal((await tab.post("/account/delete")).location, "/?done=deleted");
  for (const table of ["user", "session", "account", "passkey"]) assert.deepEqual(rows(app, table, "id"), [], table);
  assert.deepEqual(
    [...tab.cookies.keys()].filter((k) => k === "mdev" || k.endsWith("session_token")),
    [],
  );
});

test("退会できなければ、会員を残して知らせ、理由をログに出す", async (t) => {
  const { app, tab } = await signedIn(t);
  const errors = t.mock.method(console, "error", () => {});
  expireAfterCheck(t, app);
  assert.equal((await tab.post("/account/delete")).location, "/mypage?error=delete_failed");
  assert.ok(String(errors.mock.calls.at(-1)?.arguments[0]).includes("account.delete_failed"));
  assert.equal(rows(app, "user", "id").length, 1);
});

test("退会処理が失敗したら、削除完了の通知を送らない", async (t) => {
  const { app, tab } = await signedIn(t);
  t.mock.method(console, "error", () => {});
  app.hook.before = (sql) => {
    if (/DELETE FROM/i.test(sql)) throw new Error("削除の障害");
  };

  assert.equal((await tab.post("/account/delete")).status, 500);
  await app.settle();
  assert.equal(rows(app, "user", "id").length, 1);
  assert.equal(app.mails().filter((mail) => mail.subject === "【テスト会員】退会が完了しました").length, 0);
});

test("10 分を過ぎた重要な操作は、開いても送っても本人確認へ回し、理由を伝える", async (t) => {
  const { app, tab } = await signedIn(t);
  addAccount(app, "line");
  addPasskey(app, "p1");
  t.mock.timers.setTime(T0 + 10 * MINUTE);
  for (const [path, purpose, posts] of [
    ["/link/line", "LINEの登録", true],
    ["/link/google", "Googleの登録", true],
    ["/unlink/line", "LINEの解除", true],
    ["/passkeys/add", "顔・指紋でのログインの登録", false],
    ["/passkeys/p1/delete", "パスキーの削除", true],
    ["/account/delete", "退会", true],
    ["/profile", "お名前の変更", true],
    ["/phone/change", "電話番号の登録・変更", true],
    ["/email/change", "メールアドレスの登録・変更", true],
  ] as const) {
    for (const send of posts ? ([tab.get, tab.post] as const) : [tab.get]) {
      tab.cookies.delete("reauth_intent");
      assert.equal((await send(path)).location, "/reauth", path);
      assert.match((await tab.get("/reauth")).text, new RegExp(`<p>「${purpose}」の前に`), path);
    }
  }
  assert.deepEqual([rows(app, "user", "id").length, rows(app, "account", "id").length], [1, 1]);
  assert.equal(rows(app, "passkey", "id").length, 1);
});

test("/api/me: 会員の情報を返す。内部用のメールアドレスは出さず、足りない項目は null にする", async (t) => {
  const { app, tab } = await signedIn(t);
  const body = async (): Promise<unknown> => JSON.parse((await tab.get("/api/me")).text);
  const full = {
    username: null,
    iconUrl: null,
    id: "u1",
    name: "山田 太郎",
    familyName: "山田",
    givenName: "太郎",
    familyNameKana: "ヤマダ",
    givenNameKana: "タロウ",
    email: "taro@example.jp",
    emailVerified: true,
    phoneNumber: "09011112222",
    onboarded: true,
    createdAt: new Date(T0).toISOString(),
  };
  assert.deepEqual(await body(), full);
  app.db.exec('UPDATE "user" SET "phoneNumber" = NULL');
  assert.deepEqual(await body(), { ...full, phoneNumber: null, onboarded: false }, "電話番号だけで決まる");
  app.db
    .prepare(
      'UPDATE "user" SET "email" = ?, "emailVerified" = 0, "familyName" = NULL, "givenName" = NULL, "familyNameKana" = NULL, "givenNameKana" = NULL, "phoneNumber" = \'09011112222\'',
    )
    .run("line-x@noemail.invalid");
  assert.deepEqual(await body(), {
    ...full,
    familyName: null,
    givenName: null,
    familyNameKana: null,
    givenNameKana: null,
    email: null,
    emailVerified: false,
  });
  const none = await app.browser().get("/api/me");
  assert.deepEqual([none.status, none.text], [401, '{"error":"unauthorized"}']);
});

test("メールアドレスが使えなくなった方への案内: 使えるログイン方法と、お問い合わせ先を出す", async (t) => {
  const on = await startApp(t, { config: { supportUrl: "https://example.jp/support" } })
    .browser()
    .get("/help/recovery");
  const off = await startApp(t, { config: { providers: { line: false, google: false } } })
    .browser()
    .get("/help/recovery");
  assert.equal(screen(on).title, "メールアドレスが使えなくなった方");
  assert.match(on.text, /LINE/);
  assert.match(on.text, /Google/);
  assert.match(on.text, /href="https:\/\/example\.jp\/support"/);
  assert.doesNotMatch(off.text, /LINE|Google|お問い合わせ/);
});

test("公開プロフィールは任意で、10分後でも本人だけが変更・削除できる", async (t) => {
  const { app, tab } = await signedIn(t);
  t.mock.timers.setTime(T0 + 11 * MINUTE);
  const path = "/mypage/public-profile";
  const anon = app.browser();
  assert.equal((await anon.get("/public-profile")).location, "/");
  assert.equal((await anon.post(path, { username: "猫" })).location, "/");
  assert.equal((await tab.get("/public-profile")).location, "/mypage#public-profile");
  const page = await tab.get("/mypage");
  assert.equal(page.status, 200);
  assert.doesNotMatch(page.text, /必須|aria-required="true"/);
  assert.match(page.text, /value=""/);
  for (const name of ["猫", "星 ☆"]) {
    assert.equal(
      (await tab.post(path, { username: "　" + name + " " })).location,
      "/mypage?done=public-profile#public-profile",
    );
    assert.match((await tab.get("/mypage?done=public-profile#public-profile")).text, /公開プロフィールを更新しました/);
    assert.ok((await tab.get("/mypage")).text.includes('value="' + name + '"'));
    assert.partialDeepStrictEqual(JSON.parse((await tab.get("/api/me")).text), { username: name });
  }
  const bad = await tab.post(path, { username: "<猫>" });
  assert.equal(bad.status, 400);
  assert.match(bad.text, /id="username-error">ユーザーネームに/);
  assert.deepEqual(rows(app, "user", "username"), [["星 ☆"]]);
  assert.equal((await tab.post(path, { username: "" })).location, "/mypage?done=public-profile#public-profile");
  assert.deepEqual(rows(app, "user", "username"), [[null]]);
});

test("同じユーザーネームを設定でき、削除は自分だけに反映する", async (t) => {
  const { app, tab } = await signedIn(t);
  addOther(app, { username: "猫" });
  await tab.post("/mypage/public-profile", { username: "猫" });
  assert.deepEqual(rows(app, "user", "username"), [["猫"], ["猫"]]);
  await tab.post("/mypage/public-profile", { username: "" });
  assert.deepEqual(rows(app, "user", "id", "username"), [
    ["u1", null],
    ["u2", "猫"],
  ]);
});

test("画面が送信時の判定に任せた名前（31文字、未割り当て文字だけ）は、欄のそばに理由を出し保存しない", async (t) => {
  const { tab } = await signedIn(t);
  const username = "👩‍👩‍👧‍👦".repeat(30);
  assert.equal((await tab.post("/mypage/public-profile", { username })).status, 302);
  for (const [value, reason] of [
    [username + "猫", "ユーザーネームは30文字以内で入力してください。"],
    ["\u0378", "ユーザーネームに見える文字を入力してください。"],
  ] as const) {
    const bad = await tab.post("/mypage/public-profile", { username: value });
    assert.equal(bad.status, 400);
    assert.ok(bad.text.includes(`id="username-error">${reason}`), value);
  }
  assert.partialDeepStrictEqual(JSON.parse((await tab.get("/api/me")).text), { username });
});

test("お客様情報をまとめて変更し、メールアドレスと登録日は変更させない", async (t) => {
  const { app, tab } = await signedIn(t);
  const path = "/mypage/customer";
  const edit = "/mypage?edit=customer#customer";
  const notifications = () => app.mails().filter((mail) => mail.subject === "【テスト会員】会員情報を変更しました");
  const page = await tab.get(edit);
  assert.match(page.text, /action="\/mypage\/customer"/);
  assert.match(page.text, /value="09011112222"/);
  assert.ok(screen(page).links.includes("/mypage#customer キャンセル"));
  const before = details((await tab.get("/mypage")).text);
  const input = {
    revision: screen(page).values["revision"] ?? "",
    familyName: "佐藤",
    givenName: "春",
    familyNameKana: "さとう",
    givenNameKana: "はる",
    phone: "080-1234-5678",
    email: "other@example.jp",
    createdAt: "2000",
  };
  addOther(app, { phoneNumber: "09012345678" });
  for (const bad of [{ phone: "09012345678" }, { givenNameKana: "A" }, { phone: "abc" }]) {
    const failed = await tab.post(path, { ...input, ...bad });
    assert.equal(failed.status, 400);
    assert.match(failed.text, /value="佐藤"/);
    assert.deepEqual(details((await tab.get("/mypage")).text), before);
  }
  await app.settle();
  assert.equal(notifications().length, 0, "失敗した一括保存では通知しない");
  assert.equal((await tab.post(path, input)).location, "/mypage?done=customer#customer");
  await app.settle();
  assert.equal(notifications().length, 1, "複数項目を一括保存しても通知は 1 通");
  assert.match(notifications()[0]?.text ?? "", /「お客様情報」/);
  assert.deepEqual(details((await tab.get("/mypage")).text), {
    お名前: "佐藤 春",
    "お名前（カナ）": "サトウ ハル",
    電話番号: "08012345678",
    メールアドレス: "taro@example.jp",
    登録日: "2026年12月11日",
  });
  const stale = await tab.post(path, { ...input, phone: "09011112222", givenName: "夏" });
  assert.equal(stale.status, 400);
  assert.match(stale.text, /登録情報が変わりました/);
  assert.equal(details((await tab.get("/mypage")).text)["電話番号"], "08012345678");
  await app.settle();
  assert.equal(notifications().length, 1, "失敗した保存では通知しない");
  input.revision = screen(await tab.get(edit)).values["revision"] ?? "";
  app.db.exec(`UPDATE "throttle" SET "count"=30 WHERE "key" LIKE 'taken:ip:%'`);
  const limited = await tab.post(path, { ...input, phone: "09012345555" });
  assert.match(limited.text, /確認の回数の上限/);
  assert.equal((await tab.post(path, { ...input, givenName: "夏", givenNameKana: "ナツ" })).status, 302);
  assert.equal(details((await tab.get("/mypage")).text)["お名前"], "佐藤 夏");
  await app.settle();
  assert.equal(notifications().length, 2);
  const unchanged = await tab.post(path, {
    ...input,
    revision: screen(await tab.get(edit)).values["revision"] ?? "",
    givenName: "夏",
    givenNameKana: "ナツ",
  });
  assert.equal(unchanged.location, "/mypage?done=customer#customer");
  await app.settle();
  assert.equal(notifications().length, 2, "無変更なら通知しない");
  t.mock.timers.setTime(T0 + 10 * MINUTE);
  assert.equal((await tab.get(edit)).location, "/reauth");
  assert.equal((await tab.post(path, input)).location, "/reauth");
});

test("お名前を変えない保存では、完了通知を送らない", async (t) => {
  const { app, tab } = await signedIn(t);
  const notifications = () => app.mails().filter((mail) => mail.subject === "【テスト会員】会員情報を変更しました");
  const {
    familyName = "",
    givenName = "",
    familyNameKana = "",
    givenNameKana = "",
  } = screen(await tab.get("/profile")).values;

  assert.equal(
    (await tab.post("/profile", { familyName, givenName, familyNameKana, givenNameKana })).location,
    "/mypage?done=profile",
  );
  await app.settle();
  assert.equal(notifications().length, 0);
});

/** マイページの「最近の操作」の行（操作 日時・端末） */
const history = (html: string) =>
  lines(/<section id="history">([\s\S]*?)<\/section>/.exec(html)?.[1] ?? assert.fail("最近の操作が無い"));

test("最近の操作: 本人の操作と運営の操作を新しい順に 20 件、日時（日本時間）・操作・端末名で出す。運営は「運営」とだけ出し、ほかの会員の記録は出さない", async (t) => {
  const { app, tab } = await signedIn(t);
  assert.match((await tab.get("/mypage")).text, /<section id="history">[\s\S]*?まだ記録はありません。/);
  addOther(app);
  const add = app.db.prepare(
    'INSERT INTO "auditLog" ("id", "actorId", "actorType", "action", "targetType", "targetId", "device", "reason", "createdAt") VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
  );
  const before = (seconds: number) => new Date(T0 - seconds * 1000).toISOString();
  // 本人のログイン 21 回（2 分前から 1 分おきに古く）。いちばん古い 1 回は 20 件に入らない
  for (let i = 0; i < 21; i++)
    add.run(`in${i}`, "u1", "member", "account.sign_in", "member", "u1", "Windows・Chrome", null, before(120 + i * 60));
  add.run("phone", "u1", "member", "account.change_phone", "member", "u1", "iPhone・Safari", null, before(90));
  add.run("op", "a1", "admin", "member.suspend", "member", "u1", "Mac・Safari", "問い合わせ 1234", before(60));
  // ほかの会員の操作と、運営がほかの会員に行った操作
  add.run("other", "u2", "member", "account.sign_in", "member", "u2", "Android・Chrome", null, before(0));
  add.run("other-op", "a1", "admin", "member.resume", "member", "u2", "Mac・Safari", "問い合わせ 5678", before(30));
  const page = (await tab.get("/mypage")).text;
  assert.deepEqual(history(page), [
    "会員の利用を停止 2026年12月11日 08:59・運営",
    "電話番号を変更 2026年12月11日 08:58・iPhone・Safari",
    ...Array.from(
      { length: 18 },
      (_, i) => `ログイン 2026年12月11日 08:${String(58 - i).padStart(2, "0")}・Windows・Chrome`,
    ),
  ]);
  const section = /<section id="history">[\s\S]*?<\/section>/.exec(page)?.[0] ?? "";
  for (const hidden of ["a1", "問い合わせ", "Mac・Safari", "Android", "会員の利用を再開"])
    assert.doesNotMatch(section, new RegExp(hidden));
});

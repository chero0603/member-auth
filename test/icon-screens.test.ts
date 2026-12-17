// アイコンの登録・変更・削除と配信（Issue #209。docs/rules.md「ユーザーネームとアイコン」）。実物のアプリを動かし、R2 と
// Cloudflare Images だけを差し替える（test/icons.ts）。画像の変換そのもの（縦横・EXIF・切り抜く位置）は e2e で確かめる
import assert from "node:assert/strict";
import { test } from "node:test";
import { z } from "zod";
import type { App } from "./app.ts";
import { imagesError } from "./icons.ts";
import { MINUTE, rows, signedIn, type Tab, addOther } from "./flows.ts";
import { T0 } from "./helpers.ts";

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
const SVG = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><rect width="9" height="9"/></svg>');
const ICON_PATH = /^\/icons\/([A-Za-z0-9_-]{43})\.webp$/;

const upload = (tab: Tab, bytes: Uint8Array<ArrayBuffer>, name = "photo.png", type = "image/png") =>
  tab.upload("/mypage/public-profile", { icon: new File([bytes], name, { type }) });

/** 会員 u1 のアイコンの配信の URL（パス）。未設定なら null */
const iconPath = (app: App, id = "u1") => {
  const key = app.db.prepare('SELECT "iconKey" FROM "user" WHERE "id" = ?').get(id)?.["iconKey"];
  return typeof key === "string" ? `/icons/${key}.webp` : null;
};
const iconError = (html: string) => /id="icon-error">(.*?)<\/p>/.exec(html)?.[1] ?? null;
const me = async (tab: Tab) =>
  z.object({ iconUrl: z.string().nullable() }).parse(JSON.parse((await tab.get("/api/me")).text));

test("アイコンは10分後でも本人だけが登録・変更・削除でき、推測できない URL で誰にでも見え、変えると前の URL は 404 になる", async (t) => {
  const { app, tab } = await signedIn(t);
  t.mock.timers.setTime(T0 + 11 * MINUTE);
  const anon = app.browser();
  assert.equal((await anon.upload("/mypage/public-profile", { icon: new File([PNG], "a.png") })).location, "/");
  assert.equal((await anon.post("/mypage/public-profile", { removeIcon: "1" })).location, "/");
  // 未設定のときは、人の形の既定のアイコンを出す（本名の頭文字は使わない）
  for (const page of ["/mypage"]) {
    const html = (await tab.get(page)).text;
    assert.match(html, /class="icon icon-default"/, page);
    assert.doesNotMatch(html, /<img[^>]*class="icon"/, page);
  }
  assert.equal((await me(tab)).iconUrl, null);

  assert.equal((await upload(tab, PNG)).location, "/mypage?done=public-profile#public-profile");
  const first = iconPath(app);
  assert.ok(first && ICON_PATH.test(first), String(first));
  // 保存する前に、中央を正方形にした 512×512 の WebP（動く GIF は最初の 1 コマ）に作り直し、それだけを置く
  assert.deepEqual(app.conversions, [
    {
      transform: { width: 512, height: 512, fit: "cover", gravity: "center" },
      output: { format: "image/webp", anim: false },
    },
  ]);
  assert.deepEqual([...app.icons.keys()], [first.slice(1)]);
  const served = await anon.get(first);
  assert.equal(served.status, 200);
  assert.equal(served.headers.get("content-type"), "image/webp");
  assert.ok(served.text.startsWith("webp:"));
  assert.equal((await me(tab)).iconUrl, `http://localhost:8787${first}`);
  for (const page of ["/mypage"]) assert.match((await tab.get(page)).text, new RegExp(`<img[^>]*src="${first}"`), page);

  assert.equal((await upload(tab, PNG)).location, "/mypage?done=public-profile#public-profile");
  const second = iconPath(app);
  assert.ok(second && second !== first);
  assert.equal((await anon.get(first)).status, 404);
  assert.equal((await anon.get(second)).status, 200);
  assert.deepEqual([...app.icons.keys()], [second.slice(1)]);

  assert.equal(
    (await tab.post("/mypage/public-profile", { removeIcon: "1" })).location,
    "/mypage?done=public-profile#public-profile",
  );
  assert.equal(iconPath(app), null);
  assert.equal((await anon.get(second)).status, 404);
  assert.equal(app.icons.size, 0);
  assert.equal((await me(tab)).iconUrl, null);
});

test("削除は自分のアイコンだけに反映する", async (t) => {
  const { app, tab } = await signedIn(t);
  addOther(app);
  await upload(tab, PNG);
  const mine = iconPath(app);
  app.db.prepare('UPDATE "user" SET "iconKey" = ? WHERE "id" = ?').run("o".repeat(43), "u2");
  app.icons.set(`icons/${"o".repeat(43)}.webp`, new Uint8Array([1]));
  await tab.post("/mypage/public-profile", { removeIcon: "1" });
  assert.deepEqual(rows(app, "user", "id", "iconKey"), [
    ["u1", null],
    ["u2", "o".repeat(43)],
  ]);
  assert.deepEqual([...app.icons.keys()], [`icons/${"o".repeat(43)}.webp`]);
  assert.ok(mine);
});

test("形式は拡張子ではなく中身で決め、SVG・画像でないもの・大きすぎる画像・壊れた画像は、欄のそばに理由を出して保存しない", async (t) => {
  const { app, tab } = await signedIn(
    t,
    {},
    {
      images: {
        // 印の 12 バイト目で、Images の振る舞いを変える（99: 画像でない、98・96: 縦横が大きい、97: 変換で読めない）
        info: (b) => {
          if (b[11] === 99) throw imagesError(9412);
          if (b[11] === 98) return { width: 12001, height: 10 };
          return b[11] === 96 ? { width: 10001, height: 10000 } : { width: 640, height: 480 };
        },
        convert: (b) => {
          if (b[11] === 97) throw imagesError(9523);
          return new Uint8Array(b);
        },
      },
    },
  );
  const broken = new Uint8Array([...PNG.slice(0, 11), 99]);
  const huge = new Uint8Array([...PNG.slice(0, 11), 98]);
  const many = new Uint8Array([...PNG.slice(0, 11), 96]);
  const unreadable = new Uint8Array([...PNG.slice(0, 11), 97]);
  const PIXELS =
    "画像の縦横が大きすぎます。縦横それぞれ 12,000 ピクセル以下で、縦×横が 1 億ピクセル以下の画像を選んでください。";
  const tooBig = new Uint8Array(10 * 1024 * 1024 + 1);
  tooBig.set(PNG);
  const cases: [Uint8Array<ArrayBuffer>, string, string][] = [
    [SVG, "icon.png", "JPEG・PNG・WebP・GIF の画像を選んでください。SVG などほかの形式は使えません。"],
    [
      new TextEncoder().encode("hello"),
      "photo.jpg",
      "JPEG・PNG・WebP・GIF の画像を選んでください。SVG などほかの形式は使えません。",
    ],
    [new Uint8Array(), "empty.png", "画像を選んでください。"],
    [tooBig, "big.png", "画像が大きすぎます。10MB 以下の画像を選んでください。"],
    [broken, "broken.png", "画像を読み込めませんでした。壊れていないか確かめるか、別の画像を選んでください。"],
    [unreadable, "unreadable.png", "画像を読み込めませんでした。壊れていないか確かめるか、別の画像を選んでください。"],
    [huge, "huge.png", PIXELS],
    [many, "many.png", PIXELS],
  ];
  for (const [bytes, name, message] of cases) {
    const res = await upload(tab, bytes, name);
    assert.equal(res.status, 400, name);
    assert.equal(iconError(res.text), message, name);
    assert.match(res.text, /aria-invalid="true"/, name);
  }
  // 空のファイルを明示した場合
  const none = await tab.upload("/mypage/public-profile", { icon: new File([], "empty.png") });
  assert.equal(none.status, 400);
  assert.equal(iconError(none.text), "画像を選んでください。");
  assert.equal(iconPath(app), null);
  assert.equal(app.icons.size, 0);
  assert.equal(app.conversions.length, 1, "変換を頼むのは、変換で読めなかった 1 件だけ");
  // 名前と種類が GIF でも、中身が PNG なら受け付ける
  assert.equal(
    (await upload(tab, PNG, "photo.gif", "image/gif")).location,
    "/mypage?done=public-profile#public-profile",
  );
});

test("Images が使えないとき（無料枠を使い切った 9422・障害など）は、500 にせず時間をおくよう案内し、前のアイコンは残す", async (t) => {
  /** どこで失敗させるか（null なら失敗しない） */
  const failing: { at: "info" | "convert" | null; error: Error } = { at: null, error: new Error() };
  const fail = (at: "info" | "convert") => {
    if (failing.at === at) throw failing.error;
  };
  const { app, tab } = await signedIn(
    t,
    {},
    {
      images: {
        info: () => (fail("info"), { width: 640, height: 480 }),
        convert: (b) => (fail("convert"), new Uint8Array(b)),
      },
    },
  );
  const errors = t.mock.method(console, "error", () => {});
  await upload(tab, PNG);
  const before = iconPath(app);
  const cases = [
    { at: "info", error: imagesError(9422) },
    { at: "convert", error: imagesError(9422) },
    { at: "convert", error: new Error("番号の無い誤り") },
  ] as const;
  for (const c of cases) {
    Object.assign(failing, c);
    const res = await upload(tab, PNG);
    assert.equal(res.status, 503, `${c.at} ${c.error.message}`);
    assert.equal(
      iconError(res.text),
      "ただいまアイコンを登録できません。今のアイコンはそのままです。時間をおいて、もう一度お試しください。",
    );
    assert.equal(iconPath(app), before);
  }
  assert.equal((await app.browser().get(before ?? "")).status, 200);
  assert.equal(app.icons.size, 1);
  assert.equal(errors.mock.callCount(), cases.length, "画像のせいでない失敗はログに出す");
});

test("R2 の画像を消せないとき、削除は会員の情報を変えずに断り、変更は保存して前の画像のキーをログに出す", async (t) => {
  const { app, tab } = await signedIn(t);
  const errors = t.mock.method(console, "error", () => {});
  await upload(tab, PNG);
  const first = iconPath(app);
  app.iconFaults.delete = true;
  const refused = await tab.post("/mypage/public-profile", { removeIcon: "1", username: "新しい名前" });
  assert.deepEqual(rows(app, "user", "username"), [[null]]);
  assert.equal(refused.status, 503);
  assert.equal(
    iconError(refused.text),
    "ただいまアイコンを削除できません。今のアイコンはそのままです。時間をおいて、もう一度お試しください。",
  );
  assert.equal(iconPath(app), first);
  assert.equal((await app.browser().get(first ?? "")).status, 200);

  assert.equal((await upload(tab, PNG)).location, "/mypage?done=public-profile#public-profile");
  assert.notEqual(iconPath(app), first);
  const firstKey = ICON_PATH.exec(first ?? "")?.[1] ?? "";
  assert.ok(
    errors.mock.calls.some((call) => String(call.arguments[0]).includes(firstKey)),
    "運営が消せるよう、消し損ねたキーをログに出す",
  );
  app.iconFaults.delete = false;
  assert.equal(
    (await tab.post("/mypage/public-profile", { removeIcon: "1" })).location,
    "/mypage?done=public-profile#public-profile",
  );
  assert.equal(iconPath(app), null);
});

test("変換のあいだに退会していたら、置いた画像を残さない", async (t) => {
  const during = { convert: () => {} };
  const { app, tab } = await signedIn(t, {}, { images: { convert: (b) => (during.convert(), new Uint8Array(b)) } });
  during.convert = () => app.db.prepare('DELETE FROM "user" WHERE "id" = ?').run("u1");
  const res = await upload(tab, PNG);
  assert.equal(res.location, "/");
  assert.deepEqual(rows(app, "user", "id"), []);
  assert.equal(app.icons.size, 0);
});

test("配信の画像はブラウザーに置けるが、使うたびに確かめ直させ（ETag）、消したあとは前の URL でも見せない", async (t) => {
  const { app, tab } = await signedIn(t);
  await upload(tab, PNG);
  const path = iconPath(app) ?? "";
  const anon = app.browser();
  const first = await anon.get(path);
  assert.equal(first.status, 200);
  assert.equal(first.headers.get("cache-control"), "no-cache");
  const etag = first.headers.get("etag") ?? "";
  assert.match(etag, /^"[A-Za-z0-9_-]{43}"$/);
  anon.headers.set("if-none-match", etag);
  const again = await anon.get(path);
  assert.deepEqual([again.status, again.text], [304, ""]);
  await tab.post("/mypage/public-profile", { removeIcon: "1" });
  assert.equal((await anon.get(path)).status, 404);
  anon.headers.delete("if-none-match");
  assert.equal((await anon.get(path)).status, 404);
});

test("登録は同じ会員で1日20回まで（ほかの会員は数えない）", async (t) => {
  const { app, tab } = await signedIn(t);
  for (let i = 0; i < 20; i++) assert.equal((await upload(tab, PNG)).status, 302, String(i));
  const res = await upload(tab, PNG);
  assert.equal(res.status, 429);
  assert.equal(
    iconError(res.text),
    "アイコンの登録は1日20回までです。時間をおいて（最長24時間）、もう一度お試しください。",
  );
  assert.equal(app.conversions.length, 20);
  t.mock.timers.setTime(T0 + 24 * 60 * MINUTE);
  assert.equal((await upload(tab, PNG)).status, 302);
});

test("以前の会員情報に残っている Google・LINE の画像の URL は、画面にも API にも出さない", async (t) => {
  const url = "https://profile.line-scdn.net/0h-example";
  const { tab } = await signedIn(t, { image: url });
  const session = await tab.get("/api/auth/get-session");
  assert.equal(session.status, 200);
  assert.partialDeepStrictEqual(JSON.parse(session.text), { user: { email: "taro@example.jp" } });
  for (const path of ["/api/auth/get-session", "/api/me", "/mypage", "/public-profile"]) {
    const res = await tab.get(path);
    assert.ok(!res.text.includes("line-scdn"), path);
    assert.ok(!res.text.includes('"image"'), path);
  }
});

for (const action of ["変更", "退会"] as const)
  test(`${action}時の画像削除と通知が両方失敗しても、HTTP と非同期で同じ処理 ID を使う`, async (t) => {
    const { app, tab } = await signedIn(t);
    await upload(tab, PNG);
    // 送信待ちへの保存と、その中から waitUntil に渡す送信を順に待つ。
    await app.settle();
    await app.settle();
    app.iconFaults.delete = true;
    const errors = t.mock.method(console, "error", () => {});
    t.mock.method(console, "log", () => {
      throw new Error("送信の障害");
    });
    if (action === "変更") await upload(tab, PNG);
    else await tab.post("/account/delete");
    await app.settle();
    await app.settle();
    const lines = errors.mock.calls.map((call) => String(call.arguments[0]));
    const id = (line: string) => /"operation_id":"([0-9a-f-]{36})"/.exec(line)?.[1];
    const http = lines.find((line) => line.includes("icon.delete_failed")) ?? "";
    const background = lines.find((line) => line.includes("notification.retry")) ?? "";
    assert.match(http, /"phase":"http"/);
    assert.match(background, /"phase":"background"/);
    assert.ok(id(http));
    assert.equal(id(background), id(http));
  });

for (const how of ["画面", "/api/auth/delete-user"] as const)
  test(`退会すると、アイコンの画像も消える（${how}から）`, async (t) => {
    const { app, tab } = await signedIn(t);
    await upload(tab, PNG);
    const path = iconPath(app);
    assert.equal(app.icons.size, 1);
    const res = how === "画面" ? await tab.post("/account/delete") : await tab.json("/api/auth/delete-user", {});
    assert.ok(res.status < 400, `${res.status} ${res.text}`);
    assert.deepEqual(rows(app, "user", "id"), []);
    assert.equal(app.icons.size, 0);
    assert.equal((await app.browser().get(path ?? "")).status, 404);
  });

test("配信の URL の形でないキーは、R2 を見ずに 404", async (t) => {
  const { app } = await signedIn(t);
  app.icons.set("icons/../x.webp", new Uint8Array([1]));
  for (const path of ["/icons/..%2Fx.webp", "/icons/short.webp", `/icons/${"a".repeat(43)}.png`])
    assert.equal((await app.browser().get(path)).status, 404, path);
});

test("公開名と画像をまとめて更新し、片方が不正・保存不能なら両方とも変更しない", async (t) => {
  const { app, tab } = await signedIn(t);
  const path = "/mypage/public-profile";
  const file = new File([PNG], "profile.png");
  assert.equal((await tab.upload(path, { username: " 猫 ", icon: file })).status, 302);
  const before = iconPath(app);
  assert.ok(before);
  const check = () => {
    assert.equal(iconPath(app), before);
    assert.deepEqual(rows(app, "user", "username"), [["猫"]]);
    assert.equal(app.icons.size, 1);
  };
  check();
  assert.equal((await tab.upload(path, { username: "<犬>", icon: file })).status, 400);
  check();
  assert.equal((await tab.upload(path, { username: "犬", icon: new File([SVG], "x.svg") })).status, 400);
  check();
  app.iconFaults.put = true;
  const failed = await tab.upload(path, { username: "犬", icon: file });
  assert.equal(failed.status, 503);
  assert.match(failed.text, /<details open>/);
  assert.match(failed.text, /name="username"[^>]*value="犬"/);
  check();
  assert.equal((await tab.post(path, { username: "", removeIcon: "1" })).status, 302);
  assert.deepEqual(rows(app, "user", "username", "iconKey"), [[null, null]]);
  assert.equal(app.icons.size, 0);
});

test("一括削除のD1更新に失敗しても画像と公開名が残る", async (t) => {
  const { app, tab } = await signedIn(t);
  t.mock.method(console, "error", () => {});
  await upload(tab, PNG);
  const before = iconPath(app);
  app.db.exec(`CREATE TRIGGER failIcon BEFORE UPDATE OF iconKey ON user BEGIN SELECT RAISE(ABORT,'D1'); END`);
  const res = await tab.post("/mypage/public-profile", { username: "犬", removeIcon: "1" });
  assert.equal(res.status, 503);
  assert.equal(iconPath(app), before);
  assert.equal((await tab.get(before ?? "")).status, 200);
  assert.deepEqual(rows(app, "user", "username"), [[null]]);
});

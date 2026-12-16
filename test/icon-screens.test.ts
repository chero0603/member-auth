// アイコンの登録・変更・削除と配信（Issue #209。docs/rules.md「ユーザーネームとアイコン」）。実物のアプリを動かし、R2 と
// Cloudflare Images だけを差し替える（test/icons.ts）。画像の変換そのもの（縦横・EXIF・切り抜く位置）は e2e で確かめる
import assert from "node:assert/strict";
import { test } from "node:test";
import { z } from "zod";
import type { App } from "./app.ts";
import { MINUTE, rows, signedIn, type Tab, addOther } from "./flows.ts";
import { T0 } from "./helpers.ts";

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
const SVG = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><rect width="9" height="9"/></svg>');
const ICON_PATH = /^\/icons\/([A-Za-z0-9_-]{43})\.webp$/;

const upload = (tab: Tab, bytes: Uint8Array<ArrayBuffer>, name = "photo.png", type = "image/png") =>
  tab.upload("/public-profile/icon", { icon: new File([bytes], name, { type }) });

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
  assert.equal((await anon.upload("/public-profile/icon", { icon: new File([PNG], "a.png") })).location, "/");
  assert.equal((await anon.post("/public-profile/icon/delete")).location, "/");
  // 未設定のときは、人の形の既定のアイコンを出す（本名の頭文字は使わない）
  for (const page of ["/public-profile", "/mypage"]) {
    const html = (await tab.get(page)).text;
    assert.match(html, /class="icon icon-default"/, page);
    assert.doesNotMatch(html, /<img[^>]*class="icon"/, page);
  }
  assert.equal((await me(tab)).iconUrl, null);

  assert.equal((await upload(tab, PNG)).location, "/public-profile?saved=1");
  const first = iconPath(app);
  assert.ok(first && ICON_PATH.test(first), String(first));
  assert.doesNotMatch(first, /u1/);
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
  for (const page of ["/public-profile", "/mypage"])
    assert.match((await tab.get(page)).text, new RegExp(`<img[^>]*src="${first}"`), page);

  assert.equal((await upload(tab, PNG)).location, "/public-profile?saved=1");
  const second = iconPath(app);
  assert.ok(second && second !== first);
  assert.equal((await anon.get(first)).status, 404);
  assert.equal((await anon.get(second)).status, 200);
  assert.deepEqual([...app.icons.keys()], [second.slice(1)]);

  assert.equal((await tab.post("/public-profile/icon/delete")).location, "/public-profile?saved=1");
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
  await tab.post("/public-profile/icon/delete");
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
        info: (b) => {
          if (b[11] === 99) throw new Error("壊れた画像");
          return b[11] === 98 ? { width: 12001, height: 10 } : { width: 640, height: 480 };
        },
      },
    },
  );
  const broken = new Uint8Array([...PNG.slice(0, 11), 99]);
  const huge = new Uint8Array([...PNG.slice(0, 11), 98]);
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
    [huge, "huge.png", "画像の縦横が大きすぎます。縦横 12,000 ピクセル以下の画像を選んでください。"],
  ];
  for (const [bytes, name, message] of cases) {
    const res = await upload(tab, bytes, name);
    assert.equal(res.status, 400, name);
    assert.equal(iconError(res.text), message, name);
    assert.match(res.text, /aria-invalid="true"/, name);
  }
  // ファイルを選ばずに送っても同じ
  const none = await tab.upload("/public-profile/icon", {});
  assert.equal(none.status, 400);
  assert.equal(iconError(none.text), "画像を選んでください。");
  assert.equal(iconPath(app), null);
  assert.equal(app.icons.size, 0);
  assert.equal(app.conversions.length, 0);
  // 名前と種類が GIF でも、中身が PNG なら受け付ける
  assert.equal((await upload(tab, PNG, "photo.gif", "image/gif")).location, "/public-profile?saved=1");
});

test("変換できないとき（無料枠を使い切ったときなど）は、500 にせず時間をおくよう案内し、前のアイコンは残す", async (t) => {
  const failing = { now: false };
  const { app, tab } = await signedIn(
    t,
    {},
    {
      images: {
        convert: (b) => {
          if (failing.now) throw new Error("9422: limit exceeded");
          return new Uint8Array(b);
        },
      },
    },
  );
  const errors = t.mock.method(console, "error", () => {});
  await upload(tab, PNG);
  const before = iconPath(app);
  failing.now = true;
  const res = await upload(tab, PNG);
  assert.equal(res.status, 503);
  assert.equal(
    iconError(res.text),
    "ただいまアイコンを登録できません。今のアイコンはそのままです。時間をおいて、もう一度お試しください。",
  );
  assert.equal(iconPath(app), before);
  assert.equal((await app.browser().get(before ?? "")).status, 200);
  assert.equal(app.icons.size, 1);
  assert.equal(errors.mock.callCount(), 1);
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

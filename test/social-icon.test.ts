// Google・LINE での新規登録で、アイコンを取り込む（Issue #210。docs/rules.md「ユーザーネームとアイコン」）。
// 実物のアプリを動かし、Google・LINE の応答（トークンと画像の配信元）と、R2・Images だけを差し替える
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { type App, startApp } from "./app.ts";
import { addAccount, addMember, comeBack, idToken, lastCode, type Provider, rows, signIn, type Tab } from "./flows.ts";
import { imagesError } from "./icons.ts";

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 1, 2, 3]);
const PICTURE = {
  line: "https://profile.line-scdn.net/0hAbCdEf",
  google: "https://lh3.googleusercontent.com/a/ACg8ocK=s96-c",
} as const;
const PROFILE = {
  line: { sub: "U-1", name: "はなこ", picture: PICTURE.line },
  google: {
    sub: "G-1",
    email: "hanako@example.jp",
    email_verified: true,
    given_name: "花子",
    family_name: "佐藤",
    picture: PICTURE.google,
  },
} as const;
const FORM = {
  familyName: "佐藤",
  givenName: "花子",
  familyNameKana: "サトウ",
  givenNameKana: "ハナコ",
  phone: "07020000001",
};

/** 画像の配信元への要求（URL と、fetch に渡した転送の扱い・打ち切りの合図） */
type ImageRequest = { url: string; redirect: RequestRedirect | undefined; signal: AbortSignal | null | undefined };

/**
 * LINE・Google が profile の人だと返し、画像の配信元は image の応答を返すようにする。images は配信元への要求の一覧
 */
function answerWith(t: TestContext, profile: object, image: (r: ImageRequest) => Promise<Response> | Response) {
  const images: ImageRequest[] = [];
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url.startsWith(PICTURE.line) || url.startsWith(PICTURE.google) || url.includes("example.net")) {
      const request = { url, redirect: init?.redirect, signal: init?.signal };
      images.push(request);
      return image(request);
    }
    return Response.json({ access_token: "at", token_type: "Bearer", expires_in: 3600, id_token: idToken(profile) });
  });
  return images;
}

const png = () => new Response(PNG, { headers: { "content-type": "image/png" } });

/** LINE・Google で始めて、新規登録を終える（LINE はメールアドレスを入力し、コードで確かめる） */
async function signUpWith(app: App, tab: Tab, provider: Provider) {
  await comeBack(tab, provider, (await tab.post(`/login/${provider}`)).location);
  if (provider === "google") return tab.post("/signup", FORM);
  assert.equal((await tab.post("/signup", { ...FORM, email: "hanako@example.jp" })).location, "/signup/verify");
  return tab.post("/signup/verify", { otp: lastCode(app) });
}

/** 登録した会員のアイコンのキーと、Better Auth の image（Google・LINE の URL は置かない） */
const iconOf = (app: App) => rows(app, "user", "iconKey", "image");

for (const provider of ["line", "google"] as const) {
  test(`${provider} で新規登録を終えると、画像を取り込んで R2 に置き、${provider} の URL は使わない`, async (t) => {
    const app = startApp(t);
    const tab = app.browser();
    const images = answerWith(t, PROFILE[provider], png);
    const done = await signUpWith(app, tab, provider);
    assert.equal(done.location, "/mypage?done=registered");
    assert.deepEqual(
      images.map((r) => [r.url, r.redirect, r.signal instanceof AbortSignal]),
      [[PICTURE[provider], "manual", true]],
    );
    const [key, image] = iconOf(app)[0] ?? assert.fail("会員ができていない");
    assert.match(String(key), /^[A-Za-z0-9_-]{43}$/);
    assert.equal(image, null);
    // 自分で登録したときと同じく、512×512 の WebP に作り直したものだけを置く
    assert.deepEqual([...app.icons.keys()], [`icons/${String(key)}.webp`]);
    assert.deepEqual(app.conversions, [
      {
        transform: { width: 512, height: 512, fit: "cover", gravity: "center" },
        output: { format: "image/webp", anim: false },
      },
    ]);
    const mypage = await tab.get("/mypage");
    assert.ok(mypage.text.includes(`<img class="icon" src="/icons/${String(key)}.webp"`));
    assert.ok(!mypage.text.includes(PICTURE[provider]));
  });
}

/** 取り込めないときの配信元の応答（どれも新規登録は終わり、アイコンは未設定） */
const failures: [string, (r: ImageRequest) => Promise<Response> | Response][] = [
  ["画像が無い（404。中身が画像でも使わない）", () => new Response(PNG, { status: 404 })],
  [
    "つながらない（誤りの文に URL を含む）",
    ({ url }) => {
      throw new TypeError(`Fetch API cannot load: ${url}`, { cause: new Error(url) });
    },
  ],
  ["転送（追わない）", () => new Response(null, { status: 302, headers: { location: "https://example.net/a.png" } })],
  ["10MB を超えると申告", () => new Response(PNG, { headers: { "content-length": String(10 * 1024 * 1024 + 1) } })],
  ["画像でない（SVG）", () => new Response('<svg xmlns="http://www.w3.org/2000/svg"/>')],
];

for (const [name, image] of failures) {
  test(`画像を取り込めないときも、新規登録は終わり、アイコンは未設定（${name}）`, async (t) => {
    const app = startApp(t);
    const tab = app.browser();
    const errors = t.mock.method(console, "error", () => {});
    const images = answerWith(t, PROFILE.google, image);
    assert.equal((await signUpWith(app, tab, "google")).location, "/mypage?done=registered");
    // 画像の URL は会員を指しうるので、ログに出さない
    const logged = errors.mock.calls
      .flatMap((c) => c.arguments)
      .map((a) => (a instanceof Error ? `${a.message} ${String(a.cause)}` : String(a)));
    assert.ok(!logged.some((line) => line.includes("googleusercontent")), logged.join("\n"));
    assert.deepEqual(
      images.map((r) => r.url),
      [PICTURE.google],
      "転送先は取りに行かない",
    );
    assert.deepEqual(iconOf(app), [[null, null]]);
    assert.equal(app.icons.size, 0);
    assert.equal(app.conversions.length, 0);
  });
}

test("縦横が大きすぎる画像は、変換せずに取り込まない（新規登録は終わり、アイコンは未設定）", async (t) => {
  const app = startApp(t, { images: { info: () => ({ width: 12001, height: 100 }) } });
  const tab = app.browser();
  answerWith(t, PROFILE.google, png);
  assert.equal((await signUpWith(app, tab, "google")).location, "/mypage?done=registered");
  assert.deepEqual([iconOf(app), app.icons.size, app.conversions.length], [[[null, null]], 0, 0]);
});

test("R2 に置けないときも、新規登録は終わり、アイコンは未設定", async (t) => {
  const app = startApp(t);
  const tab = app.browser();
  const errors = t.mock.method(console, "error", () => {});
  app.iconFaults.put = true;
  answerWith(t, PROFILE.line, png);
  assert.equal((await signUpWith(app, tab, "line")).location, "/mypage?done=registered");
  assert.deepEqual([iconOf(app), app.icons.size], [[[null, null]], 0]);
  assert.equal((await tab.get("/mypage")).status, 200, "ログインできている");
  assert.ok(errors.mock.calls.length > 0, "運営が気付けるようにログに出す");
});

test("取り込むあいだに会員がいなくなったら、置いた画像を消す", async (t) => {
  const app = startApp(t);
  const tab = app.browser();
  answerWith(t, PROFILE.google, () => {
    // 画像を取りに行ったあいだに、退会した（会員の行が消えた）
    if (rows(app, "user", "id").length) app.db.prepare('DELETE FROM "user"').run();
    return png();
  });
  await signUpWith(app, tab, "google");
  assert.deepEqual([rows(app, "user", "id"), app.icons.size, app.conversions.length], [[], 0, 1]);
});

for (const [name, error] of [
  ["Images が使えない", imagesError(9422)],
  ["壊れた画像", imagesError(9412)],
] as const) {
  test(`変換できないときも、新規登録は終わり、アイコンは未設定（${name}）`, async (t) => {
    const app = startApp(t, {
      images: {
        convert: () => {
          throw error;
        },
      },
    });
    const tab = app.browser();
    t.mock.method(console, "error", () => {});
    answerWith(t, PROFILE.line, png);
    assert.equal((await signUpWith(app, tab, "line")).location, "/mypage?done=registered");
    assert.deepEqual(iconOf(app), [[null, null]]);
    assert.equal(app.icons.size, 0);
  });
}

test("大きさを申告せずに 10MB を超えて送ってくる画像は、読むのを打ち切る（新規登録は終わり、アイコンは未設定）", async (t) => {
  const app = startApp(t);
  const tab = app.browser();
  t.mock.method(console, "error", () => {});
  const MB = 1024 * 1024;
  let sent = 0;
  let cancelled = false;
  answerWith(t, PROFILE.google, () => {
    const chunk = new Uint8Array(MB);
    chunk.set(PNG);
    // 終わりの無い応答。打ち切らなければ、読み続けて終わらない
    return new Response(
      new ReadableStream<Uint8Array>({
        pull: (controller) => {
          sent += MB;
          controller.enqueue(chunk);
        },
        cancel: () => {
          cancelled = true;
        },
      }),
    );
  });
  assert.equal((await signUpWith(app, tab, "google")).location, "/mypage?done=registered");
  assert.ok(cancelled, "配信元からの読み込みを止める");
  assert.ok(sent <= 12 * MB, `${sent / MB}MB まで読んだ`);
  assert.deepEqual(iconOf(app), [[null, null]]);
  assert.equal(app.icons.size, 0);
});

test("配信元が 3 秒以内に応えないときは打ち切り、新規登録を終える（アイコンは未設定）", async (t) => {
  const app = startApp(t);
  const tab = app.browser();
  t.mock.method(console, "error", () => {});
  answerWith(
    t,
    PROFILE.google,
    ({ signal }) =>
      new Promise<Response>((resolve, reject) => {
        // 打ち切られなければ 6 秒後に応える（打ち切らない作りでも、テストが止まり続けないように）
        const late = setTimeout(() => resolve(png()), 6000);
        signal?.addEventListener("abort", () => {
          clearTimeout(late);
          reject(signal.reason);
        });
      }),
  );
  const started = performance.now();
  assert.equal((await signUpWith(app, tab, "google")).location, "/mypage?done=registered");
  const waited = performance.now() - started;
  assert.ok(waited >= 2900 && waited < 5000, `${waited}ms`);
  assert.deepEqual(iconOf(app), [[null, null]]);
});

test("途中で「登録をやめる」を押した人の画像は取り込まない", async (t) => {
  const app = startApp(t);
  const tab = app.browser();
  const images = answerWith(t, PROFILE.line, png);
  await comeBack(tab, "line", (await tab.post("/login/line")).location);
  assert.match((await tab.get("/signup")).text, /LINE のアイコンも登録します/);
  assert.equal((await tab.post("/signup/cancel")).location, "/?done=signup_cancelled");
  assert.deepEqual([images.length, rows(app, "user", "id"), app.icons.size], [0, [], 0]);
});

for (const provider of ["line", "google"] as const) {
  test(`すでにいる会員の ${provider} でのログインと、ログイン方法の追加では、アイコンは変わらない`, async (t) => {
    const app = startApp(t);
    addMember(app);
    addAccount(app, provider);
    addMember(app, { id: "u2", email: "jiro@example.jp", phoneNumber: "09099998888" });
    // u1 は登録済みの ${provider} でログインする
    const images = answerWith(t, { ...PROFILE[provider], sub: `${provider}-1` }, png);
    const tab = app.browser();
    assert.equal((await comeBack(tab, provider, (await tab.post(`/login/${provider}`)).location)).location, "/mypage");
    // u2 はメールのコードでログインし、マイページから ${provider} を足す
    const other = app.browser();
    await signIn(app, other, "jiro@example.jp");
    answerWith(t, { ...PROFILE[provider], sub: "new-sub" }, png);
    const linked = await comeBack(other, provider, (await other.post(`/link/${provider}`)).location);
    assert.doesNotMatch(linked.location ?? "", /error/);
    assert.deepEqual(rows(app, "account", "accountId", "userId"), [
      [`${provider}-1`, "u1"],
      ["new-sub", "u2"],
    ]);
    assert.deepEqual([images.length, rows(app, "user", "iconKey"), app.icons.size], [0, [[null], [null]], 0]);
  });
}

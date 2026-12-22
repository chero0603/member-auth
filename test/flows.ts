// 画面の流れのテスト（src/features/）の補助。会員を置く・ログインする・LINE と Google の応答を差し替える・画面の中身を読み取る
import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import { type App, startApp } from "./app.ts";
import { T0 } from "./helpers.ts";

export const MINUTE = 60_000;
export const TARO = "taro@example.jp";
export type Tab = ReturnType<App["browser"]>;
export type Provider = "line" | "google";
type Res = Awaited<ReturnType<Tab["get"]>>;

/** 会員を置く。既定は登録の済んだ会員 u1 */
export function addMember({ db }: App, over: Record<string, string | number | null> = {}) {
  const row = {
    id: "u1",
    name: "山田 太郎",
    email: TARO,
    emailVerified: 1,
    createdAt: new Date(T0).toISOString(),
    updatedAt: new Date(T0).toISOString(),
    familyName: "山田",
    givenName: "太郎",
    familyNameKana: "ヤマダ",
    givenNameKana: "タロウ",
    phoneNumber: "09011112222",
    ...over,
  };
  const names = Object.keys(row);
  db.prepare(
    `INSERT INTO "user" (${names.map((n) => `"${n}"`).join(", ")}) VALUES (${names.map(() => "?").join(", ")})`,
  ).run(...Object.values(row));
}

export const addOther = (app: App, over: Record<string, string | number | null> = {}) => {
  addMember(app, { id: "u2", email: "jiro@example.jp", phoneNumber: "09033334444", ...over });
};

/** 会員 userId に LINE・Google を連携する */
export const addAccount = ({ db }: App, provider: string, userId = "u1") =>
  db
    .prepare(
      'INSERT INTO "account" ("id", "accountId", "providerId", "userId", "createdAt", "updatedAt") VALUES (?, ?, ?, ?, ?, ?)',
    )
    .run(`a-${provider}`, `${provider}-1`, provider, userId, "d", "d");

/** 会員 userId のパスキーを置く */
export const addPasskey = ({ db }: App, id: string, over: Record<string, string | number | null> = {}) => {
  const row = {
    id,
    name: "iPhone",
    publicKey: "k",
    userId: "u1",
    credentialID: `c-${id}`,
    counter: 0,
    deviceType: "multiDevice",
    backedUp: 1,
    createdAt: new Date(T0).toISOString(),
    ...over,
  };
  const names = Object.keys(row);
  db.prepare(
    `INSERT INTO "passkey" (${names.map((n) => `"${n}"`).join(", ")}) VALUES (${names.map(() => "?").join(", ")})`,
  ).run(...Object.values(row));
};

/** 届いた最後のメールの確認コード */
export const lastCode = (app: App) =>
  /コード (\d{6})/.exec(app.mails().at(-1)?.subject ?? "")?.[1] ?? assert.fail("コードが届かない");
export const wrongCode = (app: App) => (lastCode(app) === "000000" ? "111111" : "000000");

/** メールのコードでログインする（会員がいなければ、新規登録の画面へ進む） */
export async function signIn(app: App, tab: Tab, email = TARO) {
  await tab.post("/login/email", { email });
  return tab.post("/login/email/verify", { otp: lastCode(app) });
}

/** 時計を T0 で止めて、アプリを動かす */
export function startAt(t: TestContext, over?: Parameters<typeof startApp>[1]) {
  t.mock.timers.enable({ apis: ["Date"], now: T0 });
  return startApp(t, over);
}

/** 会員 u1 がログインしたところ */
export async function signedIn(
  t: TestContext,
  member: Record<string, string | number | null> = {},
  over?: Parameters<typeof startApp>[1],
) {
  const app = startAt(t, over);
  addMember(app, member);
  const tab = app.browser();
  const id = `s-${app.mails().length}`;
  const token = "token-value-0123456789abcdef";
  const at = new Date(T0).toISOString();
  app.db
    .prepare(
      'INSERT INTO "session" ("id", "expiresAt", "token", "createdAt", "updatedAt", "userId") VALUES (?, ?, ?, ?, ?, ?)',
    )
    .run(id, new Date(T0 + 60 * 24 * 60 * MINUTE).toISOString(), token, at, at, "u1");
  tab.cookies.set("better-auth.session_token", await signed(app, token));
  return { app, tab };
}

/** マイページの「編集」で、お客様情報を保存する（省いた欄は addMember の会員のまま） */
export async function saveCustomer(tab: Tab, values: Record<string, string>) {
  const revision = screen(await tab.get("/mypage?edit=customer")).values["revision"] ?? "";
  const member = {
    familyName: "山田",
    givenName: "太郎",
    familyNameKana: "ヤマダ",
    givenNameKana: "タロウ",
    phone: "09011112222",
  };
  return tab.post("/mypage/customer", { revision, ...member, ...values });
}

const base64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));

/** Better Auth のセッションの Cookie の値（HMAC-SHA256 の署名つき） */
async function signed(app: App, token: string) {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(app.bindings.secrets.authSecret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(token));
  return encodeURIComponent(`${token}.${base64(new Uint8Array(mac))}`);
}

const base64url = (v: object) =>
  base64(new TextEncoder().encode(JSON.stringify(v)))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
export const idToken = (profile: object) => `${base64url({ alg: "none" })}.${base64url(profile)}.x`;

/** LINE・Google が、この人だと返すようにする */
export const answerAs = (t: TestContext, profile: object) =>
  t.mock.method(globalThis, "fetch", async () =>
    Response.json({ access_token: "at", token_type: "Bearer", expires_in: 3600, id_token: idToken(profile) }),
  );

/** LINE・Google の画面へ送られたあと、同意して戻る */
export async function comeBack(tab: Tab, provider: Provider, location: string | null) {
  const state = new URL(location ?? assert.fail("LINE・Google の画面へ送られない")).searchParams.get("state");
  return tab.get(`/api/auth/callback/${provider}?code=code&state=${state}`);
}

export const rows = ({ db }: App, table: string, ...columns: string[]) =>
  db
    .prepare(`SELECT * FROM "${table}"`)
    .all()
    .map((r) => columns.map((c) => r[c]));

const text = (html: string) =>
  html
    .replace(/<[^>]*>/g, "")
    .replaceAll("&amp;", "&")
    .replaceAll("&#39;", "'")
    .replaceAll("&quot;", '"')
    .trim();
/** 組の並びを、名前から文字を引く表にする */
export const table = (pairs: [string, string][]): Record<string, string | undefined> => Object.fromEntries(pairs);
const all = (html: string, pattern: RegExp) => [...html.matchAll(pattern)];

/** 画面の中身。題名・見出し・知らせ・欄の値と誤り・押せる操作（フォームの送り先とボタン、ボタンの形のリンク） */
export function screen(res: Res) {
  const html = res.text;
  return {
    status: res.status,
    title: text(/<title>(.*)｜テスト会員<\/title>/.exec(html)?.[1] ?? ""),
    heading: text(/<h1>(.*?)<\/h1>/.exec(html)?.[1] ?? ""),
    notices: all(html, /<p class="alert (error|info)" role="[a-z]+">(.*?)<\/p>/g).map(
      (m) => `${m[1]}: ${text(m[2] ?? "")}`,
    ),
    /** 欄に結び付かない誤り */
    pageErrors: all(html, /<li>(?!<a)([^<]+)(.*?)<\/li>/g)
      .filter((m) => html.indexOf("data-error-summary") >= 0 && m.index < html.indexOf("<form"))
      .map((m) => text(m[0])),
    errors: table(all(html, /id="([A-Za-z]+)-error">(.*?)<\/p>/g).map((m) => [m[1] ?? "", text(m[2] ?? "")])),
    values: table(
      all(html, /<input id="([A-Za-z]+)"[^>]* value="([^"]*)"/g).map((m) => [m[1] ?? "", text(m[2] ?? "")]),
    ),
    actions: all(
      html,
      /<form method="post" action="([^"]*)"[\s\S]*?<button(?![^>]*type="button")[^>]*>(.*?)<\/button>/g,
    ).map((m) => `${m[1]} ${text(m[2] ?? "")}`),
    links: all(html, /<a class="btn[^"]*" href="([^"]*)">(.*?)<\/a>/g).map((m) => `${m[1]} ${text(m[2] ?? "")}`),
    /** 再送できるまでの秒数 */
    wait: Number(/data-wait="(\d+)"/.exec(html)?.[1] ?? 0),
  };
}

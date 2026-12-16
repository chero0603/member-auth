// アイコンの画像の受け付け（docs/rules.md「ユーザーネームとアイコン」）。画面の側（src/client/icon-rules.client.js）も同じ規則で
// 選んだ画像を確かめる（切り抜く前に断るため）。画面の規則はブラウザ用のスクリプトなので、node:vm で動かして比べる
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { z } from "zod";
import { decision as test } from "./decision.ts";
import {
  ICON_BROKEN,
  ICON_FETCH_TIMEOUT_MS,
  ICON_DAILY_LIMIT,
  ICON_DAILY_MAX,
  ICON_MAX_BYTES,
  ICON_DELETE_UNAVAILABLE,
  ICON_UNAVAILABLE,
  iconFileError,
  iconImagesFailure,
  iconPixelsError,
  iconSourceUrl,
  iconType,
} from "../src/domain/icon.ts";

/** 数のバイトと ASCII の文字列をつなげた中身 */
const bytes = (...parts: (number[] | string)[]) =>
  new Uint8Array(parts.flatMap((p) => (typeof p === "string" ? [...new TextEncoder().encode(p)] : p)));

const JPEG = bytes([0xff, 0xd8, 0xff, 0xe0]);
const PNG = bytes([0x89], "PNG\r\n\x1a\n");
const GIF87 = bytes("GIF87a");
const GIF89 = bytes("GIF89a");
const WEBP = bytes("RIFF", [0x10, 0, 0, 0], "WEBP");
const SVG = bytes('<svg xmlns="http://www.w3.org/2000/svg">');
const TEXT = bytes("hello");
const BMP = bytes("BM", [0, 0, 0, 0]);
const RIFF_WAVE = bytes("RIFF", [0x10, 0, 0, 0], "WAVE");
const HEAD_CASES = [
  JPEG,
  PNG,
  GIF87,
  GIF89,
  WEBP,
  SVG,
  TEXT,
  BMP,
  RIFF_WAVE,
  new Uint8Array(),
  bytes([0xff, 0xd8]), // JPEG の頭だけ
  bytes([0x89], "PNG\r\n\x1a"), // PNG の印が 1 バイト足りない
  bytes("GIF88a"),
  bytes("RIFF", [0x10, 0, 0, 0], "WEB"),
  bytes("RIFX", [0x10, 0, 0, 0], "WEBP"), // RIFF で始まらない
];

test("形式は先頭のバイトで決め、JPEG・PNG・WebP・GIF だけを受け付ける", () => {
  assert.equal(iconType(JPEG), "image/jpeg");
  assert.equal(iconType(PNG), "image/png");
  assert.equal(iconType(GIF87), "image/gif");
  assert.equal(iconType(GIF89), "image/gif");
  assert.equal(iconType(WEBP), "image/webp");
  for (const head of HEAD_CASES.slice(5)) assert.equal(iconType(head), null, String(head));
});

test("10MB を超える画像・画像でないもの・SVG・空のファイルは、次にどうすればよいかを添えて断る", () => {
  assert.equal(iconFileError(1, JPEG), null);
  assert.equal(iconFileError(ICON_MAX_BYTES, PNG), null);
  assert.equal(ICON_MAX_BYTES, 10 * 1024 * 1024);
  assert.equal(iconFileError(0, new Uint8Array()), "画像を選んでください。");
  assert.equal(iconFileError(ICON_MAX_BYTES + 1, PNG), "画像が大きすぎます。10MB 以下の画像を選んでください。");
  for (const head of [SVG, TEXT, BMP])
    assert.equal(
      iconFileError(100, head),
      "JPEG・PNG・WebP・GIF の画像を選んでください。SVG などほかの形式は使えません。",
    );
});

const PIXELS_ERROR =
  "画像の縦横が大きすぎます。縦横それぞれ 12,000 ピクセル以下で、縦×横が 1 億ピクセル以下の画像を選んでください。";
/** 縦横の上限の前後（縦×横の上限は 1 億ピクセル。Images が変換できる入力の上限） */
const PIXEL_CASES: [number, number, boolean][] = [
  [1, 1, true],
  [12000, 8333, true], // 99,996,000 ピクセル
  [8333, 12000, true],
  [10000, 10000, true], // ちょうど 1 億
  [10000, 10001, false],
  [12000, 8334, false],
  [12001, 10, false],
  [10, 12001, false],
];

test("縦横がそれぞれ 12,000 ピクセルを超えるか、縦×横が 1 億ピクセルを超える画像は断る", () => {
  for (const [w, h, ok] of PIXEL_CASES) assert.equal(iconPixelsError(w, h), ok ? null : PIXELS_ERROR, `${w}×${h}`);
});

test("Images が画像のせいで断ったときは別の画像を、それ以外（上限・障害・番号なし）は時間をおくよう案内する", () => {
  for (const code of [9412, 9413, 9520, 9523]) assert.equal(iconImagesFailure(code), "broken", String(code));
  for (const code of [9422, 9432, 9509, 9524, 0, undefined])
    assert.equal(iconImagesFailure(code), "unavailable", String(code));
});

test("登録は同じ会員で 1 日（24 時間）20 回まで。上限と変換できないときは、時間をおけばよいことと、今のアイコンが残ることを伝える", () => {
  assert.deepEqual(ICON_DAILY_LIMIT, { windowSec: 86400, max: 20 });
  assert.equal(ICON_DAILY_MAX, "アイコンの登録は1日20回までです。時間をおいて（最長24時間）、もう一度お試しください。");
  assert.equal(
    ICON_UNAVAILABLE,
    "ただいまアイコンを登録できません。今のアイコンはそのままです。時間をおいて、もう一度お試しください。",
  );
  assert.equal(
    ICON_DELETE_UNAVAILABLE,
    "ただいまアイコンを削除できません。今のアイコンはそのままです。時間をおいて、もう一度お試しください。",
  );
});

test("新規登録で取り込む画像は、Google・LINE の画像の配信元の https の URL だけ", () => {
  const ok: ["google" | "line", string][] = [
    ["google", "https://lh3.googleusercontent.com/a/ACg8ocK=s96-c"],
    ["google", "https://lh6.googleusercontent.com/a-/AOh14G"],
    ["line", "https://profile.line-scdn.net/0hAbCdEf"],
  ];
  for (const [provider, url] of ok) assert.equal(iconSourceUrl(provider, url), url, url);
  const ng: ["google" | "line", unknown][] = [
    ["google", "http://lh3.googleusercontent.com/a/x"], // https でない
    ["google", "https://lh3.googleusercontent.com:8443/a/x"], // ほかのポート
    ["google", "https://someone@lh3.googleusercontent.com/a/x"], // 利用者名つき
    ["google", "https://:x@lh3.googleusercontent.com/a/x"], // パスワードつき
    ["google", "https://lh3.googleusercontent.com.example.com/a/x"],
    ["google", "https://evil.example/lh3.googleusercontent.com"],
    ["google", "https://lh2.googleusercontent.com/a/x"],
    ["google", "https://profile.line-scdn.net/0h"], // LINE の配信元は Google では使わない
    ["line", "https://lh3.googleusercontent.com/a/x"],
    ["line", "https://obs.line-scdn.net/0h"],
    ["line", "https://127.0.0.1/x"],
    ["line", "file:///etc/passwd"],
    ["line", "not a url"],
    ["line", ""],
    ["line", undefined],
    ["line", 1],
    ["line", ["https://profile.line-scdn.net/0h"]], // 文字列でないものは、文字列にすると URL になっても受け付けない
  ];
  for (const [provider, url] of ng) assert.equal(iconSourceUrl(provider, url), null, `${provider} ${String(url)}`);
  // 取りに行く時間の上限は 3 秒
  assert.equal(ICON_FETCH_TIMEOUT_MS, 3000);
});

const source = readFileSync(new URL("../src/client/icon-rules.client.js", import.meta.url), "utf8");
const sandbox: Record<string, unknown> = {};
runInNewContext(source, sandbox);
const client = z
  .object({
    iconFileError: z.custom<(size: number, head: Uint8Array) => string | null>((v) => typeof v === "function"),
    iconPixelsError: z.custom<(width: number, height: number) => string | null>((v) => typeof v === "function"),
    broken: z.string(),
  })
  .parse(sandbox["memberAuthIcon"]);

test("画面とサーバーで、選んだ画像を断る文が同じになる", () => {
  for (const size of [0, 1, ICON_MAX_BYTES, ICON_MAX_BYTES + 1])
    for (const head of HEAD_CASES) {
      const fromClient = client.iconFileError(size, head);
      assert.equal(fromClient, iconFileError(size, head), `${size} ${String(head)}`);
    }
  for (const [w, h] of PIXEL_CASES) assert.equal(client.iconPixelsError(w, h), iconPixelsError(w, h), `${w}×${h}`);
  assert.equal(client.broken, ICON_BROKEN);
});

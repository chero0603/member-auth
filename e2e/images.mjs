// e2e で使うアイコンの画像を作り、配信された画像を読む。描くのと読むのは Playwright の Chromium の canvas で行う
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { B } from "./harness.mjs";

let browser;
let page;
/** 画像を描く・読むためのページ（アプリのページは開かない） */
async function canvasPage() {
  if (!page) {
    browser = await chromium.launch();
    page = await browser.newPage();
  }
  return page;
}
export async function closeImages() {
  await browser?.close();
  browser = undefined;
  page = undefined;
}

/** 縦の帯で塗り分けた画像（colors は左から同じ幅で）。type は image/png か image/jpeg */
export async function stripes(width, height, colors, type = "image/png") {
  const p = await canvasPage();
  const b64 = await p.evaluate(
    async ({ width, height, colors, type }) => {
      const canvas = new OffscreenCanvas(width, height);
      const ctx = canvas.getContext("2d");
      for (const [i, color] of colors.entries()) {
        ctx.fillStyle = color;
        ctx.fillRect((i * width) / colors.length, 0, width / colors.length, height);
      }
      const bytes = new Uint8Array(await (await canvas.convertToBlob({ type, quality: 0.95 })).arrayBuffer());
      return btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join(""));
    },
    { width, height, colors, type },
  );
  return new Uint8Array(Buffer.from(b64, "base64"));
}

/** 画像の縦横と、points の各点の色（[r, g, b]） */
export async function pixels(bytes, points) {
  const p = await canvasPage();
  return p.evaluate(
    async ({ b64, points }) => {
      const image = await createImageBitmap(new Blob([Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0))]));
      const canvas = new OffscreenCanvas(image.width, image.height);
      const ctx = canvas.getContext("2d");
      ctx.drawImage(image, 0, 0);
      const colors = points.map(([x, y]) => Array.from(ctx.getImageData(x, y, 1, 1).data.subarray(0, 3)));
      return { width: image.width, height: image.height, colors };
    },
    { b64: Buffer.from(bytes).toString("base64"), points },
  );
}

/** 色がおおよそ同じか（WebP は非可逆なので、少しの差は許す） */
export const near = (actual, expected) => actual.every((v, i) => Math.abs(v - expected[i]) <= 40);
export const RED = [255, 0, 0];
export const GREEN = [0, 255, 0];
export const BLUE = [0, 0, 255];

/** JPEG の先頭（SOI の直後）に、画像の説明として text を持つ EXIF を足す（撮影場所などの代わり） */
export function withExif(jpeg, text) {
  const value = Buffer.from(`${text}\0`, "ascii");
  const tiff = Buffer.alloc(26);
  tiff.write("II", 0, "ascii"); // リトルエンディアン
  tiff.writeUInt16LE(42, 2);
  tiff.writeUInt32LE(8, 4); // 最初の IFD の位置
  tiff.writeUInt16LE(1, 8); // 項目は 1 つ
  tiff.writeUInt16LE(0x010e, 10); // ImageDescription
  tiff.writeUInt16LE(2, 12); // ASCII
  tiff.writeUInt32LE(value.length, 14);
  tiff.writeUInt32LE(26, 18); // 値の位置（IFD の後ろ）
  tiff.writeUInt32LE(0, 22); // 次の IFD は無い
  const body = Buffer.concat([Buffer.from("Exif\0\0", "ascii"), tiff, value]);
  const app1 = Buffer.alloc(4);
  app1.writeUInt16BE(0xffe1, 0);
  app1.writeUInt16BE(body.length + 2, 2);
  return new Uint8Array(Buffer.concat([jpeg.subarray(0, 2), app1, body, jpeg.subarray(2)]));
}

/** GIF の 1 コマ（1×1。0.1 秒。画素はパレットの何番目かを LZW で符号にしたもの） */
const gifFrame = (lzw) => [
  [0x21, 0xf9, 4, 0, 10, 0, 0, 0],
  [0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0],
  [2, 2, ...lzw, 0],
];
/** 2 コマの動く GIF（1×1。1 コマ目が赤、2 コマ目が青） */
export const ANIMATED_GIF = new Uint8Array(
  [
    [...Buffer.from("GIF89a", "ascii")],
    [1, 0, 1, 0, 0x80, 0, 0], // 1×1、2 色のパレット
    [255, 0, 0, 0, 0, 255], // パレット: 赤、青
    [0x21, 0xff, 0x0b, ...Buffer.from("NETSCAPE2.0", "ascii"), 3, 1, 0, 0, 0], // くり返す
    ...gifFrame([0x44, 0x01]), // 赤（0 番）
    ...gifFrame([0x4c, 0x01]), // 青（1 番）
    [0x3b],
  ].flat(),
);

/** 配信された画像（ログインしていない人として取る） */
export async function fetchIcon(path) {
  const res = await fetch(B + path);
  return {
    status: res.status,
    type: res.headers.get("content-type"),
    nosniff: res.headers.get("x-content-type-options"),
    bytes: new Uint8Array(await res.arrayBuffer()),
  };
}

export async function openEditor(browser, image, iconPathOf, A) {
  const context = await browser.newContext({
    locale: "ja-JP",
    viewport: { width: 375, height: 812 },
    hasTouch: true,
  });
  await context.addCookies([...A.cookies].map(([name, value]) => ({ name, value, url: B })));

  // 画像を読み込んでいるあいだに「登録する」を押しても、仕上がりを見ないまま送らない
  const slow = await context.newPage();
  await slow.addInitScript(() => {
    globalThis.createImageBitmap = () => new Promise(() => {});
  });
  await slow.goto(`${B}/mypage`);
  await slow.click("#public-profile summary");
  await slow.setInputFiles("#icon", { name: "stripes.png", mimeType: "image/png", buffer: Buffer.from(image) });
  await slow.click("button:has-text('保存')");
  await slow.waitForTimeout(500);
  assert.equal(slow.url(), `${B}/mypage`);
  assert.equal(await iconPathOf(A), null);
  await slow.close();

  const page = await context.newPage();
  const problems = [];
  page.on("console", (m) => m.type() === "error" && problems.push(m.text()));
  page.on("pageerror", (e) => problems.push(String(e)));
  await page.goto(`${B}/mypage`);
  await page.setViewportSize({ width: 375, height: 800 });
  await page.click("#public-profile summary");
  assert.ok(await page.locator("#public-profile button[type=submit]").isDisabled());
  await page.fill("#username", "取消");
  await page.click("#public-profile a");
  await page.click("#public-profile summary");
  assert.equal(await page.inputValue("#username"), "");
  return { page, problems, context };
}

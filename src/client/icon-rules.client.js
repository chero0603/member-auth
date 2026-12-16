// アイコンに選んだ画像の確かめ（/assets/icon-rules.js）。サーバーの規則（src/domain/icon.ts）と同じ。
// 両者が同じ結果になることは test/icon.test.ts が確かめる。切り抜く前に断り、SVG などを PNG に描き直して送らないようにする
// ほかのスクリプトと名前がぶつからないよう、ブロックの中に置く
{
  const MAX_BYTES = 10 * 1024 * 1024;
  const MAX_SIDE = 12000;
  const MAX_PIXELS = 100_000_000;
  const ascii = (text) => Array.from(text, (ch) => ch.charCodeAt(0));
  const JPEG = [0xff, 0xd8, 0xff];
  const PNG = [0x89, ...ascii("PNG\r\n"), 0x1a, 0x0a];
  const GIF = [ascii("GIF87a"), ascii("GIF89a")];
  const RIFF = ascii("RIFF");
  const WEBP = ascii("WEBP");
  const startsWith = (head, sig, at = 0) => sig.every((b, i) => head[at + i] === b);

  function iconType(head) {
    if (startsWith(head, JPEG)) return "image/jpeg";
    if (startsWith(head, PNG)) return "image/png";
    if (GIF.some((sig) => startsWith(head, sig))) return "image/gif";
    if (startsWith(head, RIFF) && startsWith(head, WEBP, 8)) return "image/webp";
    return null;
  }

  globalThis.memberAuthIcon = {
    /** 選んだ画像を断る理由（size はバイト数、head は先頭の 12 バイト以上）。受け付けるなら null */
    iconFileError(size, head) {
      if (size === 0) return "画像を選んでください。";
      if (size > MAX_BYTES) return "画像が大きすぎます。10MB 以下の画像を選んでください。";
      if (!iconType(head)) return "JPEG・PNG・WebP・GIF の画像を選んでください。SVG などほかの形式は使えません。";
      return null;
    },
    /** 縦横のピクセル数で断る理由。受け付けるなら null */
    iconPixelsError(width, height) {
      if (width > MAX_SIDE || height > MAX_SIDE || width * height > MAX_PIXELS)
        return "画像の縦横が大きすぎます。縦横それぞれ 12,000 ピクセル以下で、縦×横が 1 億ピクセル以下の画像を選んでください。";
      return null;
    },
    broken: "画像を読み込めませんでした。壊れていないか確かめるか、別の画像を選んでください。",
  };
}

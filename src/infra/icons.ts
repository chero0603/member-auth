// アイコンの画像。Cloudflare Images で 512×512 の WebP に作り直し（EXIF などのメタデータは WebP の出力で落ちる）、
// 推測できない乱数のキー（base64url の 43 文字。src/domain/hash.ts の randomToken）で R2 に置く。元の画像は置かない。
// キーは会員の ID を含まず、登録のたびに新しくする。配信の URL は /icons/<キー>.webp（src/features/icons/routes.ts）
import { ICON_SIZE } from "../domain/icon.ts";
import { randomToken } from "../domain/hash.ts";

const objectKey = (key: string) => `icons/${key}.webp`;

export function iconStore(bucket: R2Bucket, images: ImagesBinding) {
  return {
    /** 画像の縦横。読めない（壊れている）ときは null */
    async size(file: Blob): Promise<{ width: number; height: number } | null> {
      try {
        const info = await images.info(file.stream());
        return "width" in info ? { width: info.width, height: info.height } : null;
      } catch {
        return null;
      }
    },
    /**
     * 中央を正方形に切り抜いて 512×512 の WebP に作り直し、置いたキーを返す。動く GIF は最初の 1 コマにする。
     * 変換できない（無料枠を使い切ったときなど）ときは null
     */
    async save(file: Blob): Promise<string | null> {
      let webp: ArrayBuffer;
      try {
        const result = await images
          .input(file.stream())
          .transform({ width: ICON_SIZE, height: ICON_SIZE, fit: "cover", gravity: "center" })
          .output({ format: "image/webp", anim: false });
        webp = await new Response(result.image()).arrayBuffer();
      } catch (e) {
        console.error("アイコンの画像を変換できませんでした", e);
        return null;
      }
      const key = randomToken();
      await bucket.put(objectKey(key), webp, { httpMetadata: { contentType: "image/webp" } });
      return key;
    },
    remove: async (key: string) => {
      await bucket.delete(objectKey(key));
    },
    /** 置いた画像の中身。無ければ null */
    get: async (key: string) => (await bucket.get(objectKey(key)))?.body ?? null,
  };
}

export type IconStore = ReturnType<typeof iconStore>;

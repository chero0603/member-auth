// アイコンの画像。Cloudflare Images で 512×512 の WebP に作り直し（EXIF などのメタデータは WebP の出力で落ちる）、
// 推測できない乱数のキー（base64url の 43 文字。src/domain/hash.ts の randomToken）で R2 に置く。元の画像は置かない。
// キーは会員の ID を含まず、登録のたびに新しくする。配信の URL は /icons/<キー>.webp（src/features/icons/routes.ts）
import { z } from "zod";
import { ICON_SIZE, type IconFailure, iconImagesFailure } from "../domain/icon.ts";
import { randomToken } from "../domain/hash.ts";

const objectKey = (key: string) => `icons/${key}.webp`;

/** Images の誤り（ImagesError）の番号。番号の無い誤りは undefined */
const imagesErrorCode = z.object({ code: z.number() }).transform((e) => e.code);
const failureOf = (e: unknown): IconFailure => iconImagesFailure(imagesErrorCode.safeParse(e).data);

export function iconStore(bucket: R2Bucket, images: ImagesBinding) {
  return {
    /** 画像の縦横 */
    async size(file: Blob): Promise<{ width: number; height: number } | IconFailure> {
      try {
        const info = await images.info(file.stream());
        // 縦横の無い応答は SVG だけ。先に中身で断っているが、来たら画像のせいとして扱う
        return "width" in info ? { width: info.width, height: info.height } : "broken";
      } catch (e) {
        const failure = failureOf(e);
        if (failure === "unavailable") console.error("アイコンの画像を読めませんでした", e);
        return failure;
      }
    },
    /** 中央を正方形に切り抜いて 512×512 の WebP に作り直し、置いたキーを返す。動く GIF は最初の 1 コマにする */
    async save(file: Blob): Promise<{ key: string } | IconFailure> {
      let webp: ArrayBuffer;
      try {
        const result = await images
          .input(file.stream())
          .transform({ width: ICON_SIZE, height: ICON_SIZE, fit: "cover", gravity: "center" })
          .output({ format: "image/webp", anim: false });
        webp = await new Response(result.image()).arrayBuffer();
      } catch (e) {
        const failure = failureOf(e);
        if (failure === "unavailable") console.error("アイコンの画像を変換できませんでした", e);
        return failure;
      }
      const key = randomToken();
      await bucket.put(objectKey(key), webp, { httpMetadata: { contentType: "image/webp" } });
      return { key };
    },
    /**
     * 置いた画像を消す。消せなかったら false を返し、運営が手で消せるようにキーをログに出す（docs/production.md
     * 「不適切なアイコンを消すとき」の 2）。キーは推測できない乱数で、会員の情報は含まない
     */
    async remove(key: string): Promise<boolean> {
      try {
        await bucket.delete(objectKey(key));
        return true;
      } catch (e) {
        console.error(`アイコンの画像を消せませんでした（キー ${key}）`, e);
        return false;
      }
    },
    /** 置いた画像があるか（中身は読まない） */
    exists: async (key: string) => (await bucket.head(objectKey(key))) !== null,
    /** 置いた画像の中身。無ければ null */
    get: async (key: string) => (await bucket.get(objectKey(key)))?.body ?? null,
  };
}

export type IconStore = ReturnType<typeof iconStore>;

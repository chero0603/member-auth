// アイコンの画像。Cloudflare Images で 512×512 の WebP に作り直し（EXIF などのメタデータは WebP の出力で落ちる）、
// 推測できない乱数のキー（base64url の 43 文字。src/domain/hash.ts の randomToken）で R2 に置く。元の画像は置かない。
// キーは会員の ID を含まず、登録のたびに新しくする。配信の URL は /icons/<キー>.webp（src/features/icons/routes.ts）
import type { Logger } from "./log.ts";
import { z } from "zod";
import {
  ICON_FETCH_TIMEOUT_MS,
  ICON_MAX_BYTES,
  ICON_SIZE,
  type IconFailure,
  iconImagesFailure,
} from "../domain/icon.ts";
import { randomToken } from "../domain/hash.ts";

const draftKey = (key: string) => `drafts/${key}.webp`;

/** 登録の有効期間を過ぎた一時画像だけを、取り消し処理が途切れたものも含めて回収する。 */
export async function cleanupDrafts(bucket: R2Bucket, now: Date) {
  let cursor: string | undefined;
  do {
    const page: R2Objects = await bucket.list({ prefix: "drafts/", ...(cursor ? { cursor } : {}) });
    const expired = page.objects.filter((o) => o.uploaded.getTime() < now.getTime() - 2 * 3600_000).map((o) => o.key);
    if (expired.length) await bucket.delete(expired);
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
}
const objectKey = (key: string) => `icons/${key}.webp`;

/** Images の誤り（ImagesError）の番号。番号の無い誤りは undefined */
const imagesErrorCode = z.object({ code: z.number() }).transform((e) => e.code);
const failureOf = (e: unknown): IconFailure => iconImagesFailure(imagesErrorCode.safeParse(e).data);

export function iconStore(bucket: R2Bucket, images: ImagesBinding, log: Logger) {
  return {
    /** 画像の縦横 */
    async size(file: Blob): Promise<{ width: number; height: number } | IconFailure> {
      try {
        const info = await images.info(file.stream());
        // 縦横の無い応答は SVG だけ。先に中身で断っているが、来たら画像のせいとして扱う
        return "width" in info ? { width: info.width, height: info.height } : "broken";
      } catch (e) {
        const failure = failureOf(e);
        if (failure === "unavailable") log.emit({ event: "icon.read_failed" });
        return failure;
      }
    },
    /** 中央を正方形に切り抜いて 512×512 の WebP に作り直し、置いたキーを返す。動く GIF は最初の 1 コマにする */
    async save(file: Blob, draft = false): Promise<{ key: string } | IconFailure> {
      let webp: ArrayBuffer;
      try {
        const result = await images
          .input(file.stream())
          .transform({ width: ICON_SIZE, height: ICON_SIZE, fit: "cover", gravity: "center" })
          .output({ format: "image/webp", anim: false });
        webp = await new Response(result.image()).arrayBuffer();
      } catch (e) {
        const failure = failureOf(e);
        if (failure === "unavailable") log.emit({ event: "icon.convert_failed" });
        return failure;
      }
      const key = randomToken();
      await bucket.put(draft ? draftKey(key) : objectKey(key), webp, { httpMetadata: { contentType: "image/webp" } });
      return { key };
    },
    /**
     * 置いた画像を消す。消せなかったら false を返し、運営が手で消せるようにキーをログに出す（docs/production.md
     * 「不適切なアイコンを消すとき」の 2）。キーは推測できない乱数で、会員の情報は含まない
     */
    async remove(key: string, draft = false): Promise<boolean> {
      try {
        await bucket.delete(draft ? draftKey(key) : objectKey(key));
        return true;
      } catch {
        if (draft) log.emit({ event: "icon.draft_delete_failed" });
        else log.publicDeleteFailed(key);
        return false;
      }
    },
    /**
     * 新規登録で取り込む LINE・Google の画像（url は src/domain/icon.ts の iconSourceUrl で確かめたもの）。転送は追わず、
     * 10MB を超えるか 3 秒を過ぎたら打ち切る。取れなければ null（URL は会員を指しうるので、ログには出さない）
     */
    async download(url: string): Promise<Blob | null> {
      try {
        const res = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(ICON_FETCH_TIMEOUT_MS) });
        if (res.status !== 200 || !res.body || Number(res.headers.get("content-length")) > ICON_MAX_BYTES) {
          await res.body?.cancel();
          return null;
        }
        // 大きさを申告しない応答も、読んだ分を数えて、上限を超えたら打ち切る
        let size = 0;
        const limited = new TransformStream<Uint8Array, Uint8Array>({
          transform(chunk, controller) {
            size += chunk.byteLength;
            if (size > ICON_MAX_BYTES) controller.error(new Error("画像が 10MB を超えました"));
            else controller.enqueue(chunk);
          },
        });
        return await new Response(res.body.pipeThrough(limited)).blob();
      } catch {
        // 例外名にも URL が入ることがあるため、失敗した操作だけを記録する。
        log.emit({ event: "icon.download_failed" });
        return null;
      }
    },
    draft: async (key: string) => (await bucket.get(draftKey(key)))?.body ?? null,
    publish: async (key: string) => {
      const object = await bucket.get(draftKey(key));
      if (!object) return null;
      const next = randomToken();
      await bucket.put(objectKey(next), object.body, { httpMetadata: { contentType: "image/webp" } });
      return next;
    },
    /** 置いた画像があるか（中身は読まない） */
    exists: async (key: string) => (await bucket.head(objectKey(key))) !== null,
    /** 置いた画像の中身。無ければ null */
    get: async (key: string) => (await bucket.get(objectKey(key)))?.body ?? null,
  };
}

export type IconStore = ReturnType<typeof iconStore>;

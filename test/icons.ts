// R2 と Cloudflare Images の代わり（画面まで動かすテストで使う。test/app.ts）。画像の変換そのもの（縦横・形式・EXIF・切り抜く位置）は、
// wrangler dev の Images（ローカルでは sharp）を使う e2e で確かめる
import { z } from "zod";

const bytesOf = async (body: unknown) =>
  new Uint8Array(await new Response(z.custom<BodyInit>().parse(body)).arrayBuffer());

/** メモリ上の R2。objects は置いたものの一覧（キー → 中身）。faults の put・delete を true にすると、置く・消すが失敗する */
export function memoryR2() {
  const objects = new Map<string, Uint8Array<ArrayBuffer>>();
  const faults = { put: false, delete: false };
  const binding = z.custom<R2Bucket>().parse({
    put: async (key: string, value: unknown) => {
      if (faults.put) throw new Error("R2 の一時的な障害");
      objects.set(key, await bytesOf(value));
      return {};
    },
    get: async (key: string) => {
      const data = objects.get(key);
      return data ? { body: new Response(data).body } : null;
    },
    head: async (key: string) => (objects.has(key) ? { key } : null),
    list: async ({ prefix }: { prefix: string }) => ({
      truncated: false,
      objects: [...objects.keys()].filter((k) => k.startsWith(prefix)).map((key) => ({ key, uploaded: new Date(0) })),
    }),
    delete: async (key: string | string[]) => {
      if (faults.delete) throw new Error("R2 の一時的な障害");
      for (const k of Array.isArray(key) ? key : [key]) objects.delete(k);
    },
  });
  return { objects, faults, binding };
}

/** Images が投げる誤り（ImagesError。番号は https://developers.cloudflare.com/images/reference/troubleshooting/） */
export const imagesError = (code: number) => Object.assign(new Error(`ERROR ${code}`), { code });

/** 画像の変換の振る舞い。info は縦横、convert は作り直した中身。投げると、その誤りで Images が断ったことになる */
export type FakeImages = {
  info: (image: Uint8Array) => { width: number; height: number };
  convert: (image: Uint8Array) => Uint8Array<ArrayBuffer>;
};

/** 既定は、どの画像も 640×480 と読み、先頭に「webp:」を付けたものを作り直した中身として返す */
const DEFAULT: FakeImages = {
  info: () => ({ width: 640, height: 480 }),
  convert: (image) => new Uint8Array([...new TextEncoder().encode("webp:"), ...image]),
};

/** Cloudflare Images の代わり。calls は変換を頼んだ内容（transform と output の引数） */
export function fakeImages(over: Partial<FakeImages> = {}) {
  const { info, convert } = { ...DEFAULT, ...over };
  const calls: { transform: unknown; output: unknown }[] = [];
  const binding = z.custom<ImagesBinding>().parse({
    info: async (stream: ReadableStream) => {
      const image = await bytesOf(stream);
      return { format: "image/png", fileSize: image.length, ...info(image) };
    },
    input: (stream: ReadableStream) => ({
      transform: (transform: unknown) => ({
        output: async (output: unknown) => {
          calls.push({ transform, output });
          const converted = convert(await bytesOf(stream));
          return { image: () => new Response(converted).body, contentType: () => "image/webp" };
        },
      }),
    }),
  });
  return { calls, binding };
}

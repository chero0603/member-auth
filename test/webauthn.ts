// テスト用のパスキーの認証器（WebAuthn。attestation は none、鍵は ES256）。ブラウザが作る登録とログインの応答を、
// Node の crypto で作る（Better Auth が実際に署名を確かめる）。e2e では Chrome の仮想の認証器を使う（e2e/browser.mjs）
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { z } from "zod";

type Cbor = number | string | Uint8Array | Map<Cbor, Cbor>;

/** バイト列をつなぐ */
function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

/** 符号なし整数の大きい桁から（ビッグエンディアン）の bytes バイト */
const uint = (n: number, bytes: number) =>
  Uint8Array.from({ length: bytes }, (_, i) => (n >>> (8 * (bytes - 1 - i))) & 0xff);

/** CBOR の頭（種類と長さ・値） */
function head(major: number, n: number): number[] {
  if (n < 24) return [(major << 5) | n];
  if (n < 0x100) return [(major << 5) | 24, n];
  return [(major << 5) | 25, n >> 8, n & 0xff];
}

/** 認証器の応答に要る分だけの CBOR（整数・文字列・バイト列・マップ） */
function cbor(value: Cbor): Uint8Array {
  if (typeof value === "number") return Uint8Array.from(value >= 0 ? head(0, value) : head(1, -1 - value));
  if (typeof value === "string") {
    const bytes = new TextEncoder().encode(value);
    return concat(Uint8Array.from(head(3, bytes.length)), bytes);
  }
  if (value instanceof Uint8Array) return concat(Uint8Array.from(head(2, value.length)), value);
  const parts = [...value].flatMap(([k, v]) => [cbor(k), cbor(v)]);
  return concat(Uint8Array.from(head(5, value.size)), ...parts);
}

const sha256 = (data: Uint8Array | string) => new Uint8Array(createHash("sha256").update(data).digest());
const b64url = (data: Uint8Array | string) =>
  btoa(String.fromCharCode(...(typeof data === "string" ? new TextEncoder().encode(data) : data)))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
const fromB64url = (text: string) =>
  Uint8Array.from(atob(text.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
const challengeOf = z.object({ challenge: z.string() });

/** UP（触れた）・UV（本人を確かめた）・AT（鍵を含む） */
const FLAGS = { UP: 0x01, UV: 0x04, AT: 0x40 };

/** 1 つのパスキーを持つ認証器。origin はアプリの BASE_URL のオリジン */
export function authenticator(origin: string) {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const jwk = z.object({ x: z.string(), y: z.string() }).parse(publicKey.export({ format: "jwk" }));
  const credentialId = crypto.getRandomValues(new Uint8Array(16));
  const rpIdHash = sha256(new URL(origin).hostname);
  let signCount = 0;
  const clientData = (type: string, options: unknown) =>
    JSON.stringify({ type, challenge: challengeOf.parse(options).challenge, origin, crossOrigin: false });
  const authData = (flags: number, extra: Uint8Array = new Uint8Array()) => {
    signCount += 1;
    return concat(rpIdHash, Uint8Array.of(flags), uint(signCount, 4), extra);
  };
  const id = b64url(credentialId);
  return {
    /** generate-register-options の応答から、verify-registration に送る応答を作る */
    register(options: unknown) {
      const coseKey = cbor(
        new Map<Cbor, Cbor>([
          [1, 2],
          [3, -7],
          [-1, 1],
          [-2, fromB64url(jwk.x)],
          [-3, fromB64url(jwk.y)],
        ]),
      );
      const attested = concat(new Uint8Array(16), uint(credentialId.length, 2), credentialId, coseKey);
      const attestation = cbor(
        new Map<Cbor, Cbor>([
          ["fmt", "none"],
          ["attStmt", new Map()],
          ["authData", authData(FLAGS.UP | FLAGS.UV | FLAGS.AT, attested)],
        ]),
      );
      return {
        id,
        rawId: id,
        type: "public-key",
        response: {
          clientDataJSON: b64url(clientData("webauthn.create", options)),
          attestationObject: b64url(attestation),
          transports: ["internal"],
        },
        clientExtensionResults: {},
        authenticatorAttachment: "platform",
      };
    },
    /** generate-authenticate-options の応答から、verify-authentication に送る応答を作る */
    authenticate(options: unknown) {
      const data = authData(FLAGS.UP | FLAGS.UV);
      const json = clientData("webauthn.get", options);
      const signature = new Uint8Array(
        sign("sha256", concat(data, sha256(json)), { key: privateKey, dsaEncoding: "der" }),
      );
      return {
        id,
        rawId: id,
        type: "public-key",
        response: { clientDataJSON: b64url(json), authenticatorData: b64url(data), signature: b64url(signature) },
        clientExtensionResults: {},
        authenticatorAttachment: "platform",
      };
    },
  };
}

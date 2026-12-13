// Cookie に置く値の暗号化（AES-GCM）。中身は利用者にも読めず、書き換えると読めない。鍵は秘密の値から HKDF で作る。
// name（Cookie の名前）を暗号文に結び付け、ある Cookie の値を別の Cookie に付け替えても読めないようにする
const encoder = new TextEncoder();
const IV_BYTES = 12;

async function keyOf(secret: string): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey("raw", encoder.encode(secret), "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: new Uint8Array(0), info: encoder.encode("member-auth sealed cookie") },
    base,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

const toBase64Url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");

const fromBase64Url = (text: string) =>
  Uint8Array.from(atob(text.replace(/-/g, "+").replace(/_/g, "/")), (ch) => ch.charCodeAt(0));

/** value を暗号化した文字列（base64url。Cookie にそのまま置ける）。同じ値でも毎回違う */
export async function seal(secret: string, name: string, value: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const encrypted = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: encoder.encode(name) },
    await keyOf(secret),
    encoder.encode(value),
  );
  const out = new Uint8Array(IV_BYTES + encrypted.byteLength);
  out.set(iv);
  out.set(new Uint8Array(encrypted), IV_BYTES);
  return toBase64Url(out);
}

/** seal した値を戻す。書き換えられた・別の名前・別の秘密・壊れた値なら null */
export async function unseal(secret: string, name: string, sealed: string): Promise<string | null> {
  try {
    const bytes = fromBase64Url(sealed);
    if (bytes.length <= IV_BYTES) return null;
    const plain = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: bytes.slice(0, IV_BYTES), additionalData: encoder.encode(name) },
      await keyOf(secret),
      bytes.slice(IV_BYTES),
    );
    return new TextDecoder().decode(plain);
  } catch {
    return null;
  }
}

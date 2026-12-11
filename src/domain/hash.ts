/** SHA-256 の 16 進文字列。端末の識別子や回数制限のキーを、元の値のまま保存しないために使う */
export async function sha256(text: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

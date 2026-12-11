// メールアドレスの扱い

export const isEmail = (s: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s) && s.length <= 254;

/**
 * 一部を伏せた形（ab***@example.jp）。@ より前は先頭 2 文字だけ残す。短いときは丸ごと見えないよう、
 * 2 文字なら先頭 1 文字だけ残し、1 文字なら全部伏せる（a*@example.jp、*@example.jp）
 */
export const maskEmail = (email: string) => {
  const [local = "", domain = ""] = email.split("@");
  // 文字単位で数える（絵文字などを途中で切らない）
  const chars = Array.from(local);
  const keep = Math.min(2, Math.max(0, chars.length - 1));
  return `${chars.slice(0, keep).join("")}${"*".repeat(Math.max(1, chars.length - keep))}@${domain}`;
};

/** 内部用アドレス（LINE で登録し、メールアドレスをまだ登録していない会員）か */
export const isPlaceholderEmail = (email: string) => email.endsWith("@noemail.invalid");

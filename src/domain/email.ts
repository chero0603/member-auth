// メールアドレスの扱い

export const isEmail = (s: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s) && s.length <= 254;

/** 一部を伏せた形（ab***@example.jp） */
export const maskEmail = (email: string) => {
  const [local = "", domain = ""] = email.split("@");
  return `${local.slice(0, 2)}${"*".repeat(Math.max(1, local.length - 2))}@${domain}`;
};

/** 内部用アドレス（LINE で登録し、メールアドレスをまだ登録していない会員）か */
export const isPlaceholderEmail = (email: string) => email.endsWith("@noemail.invalid");

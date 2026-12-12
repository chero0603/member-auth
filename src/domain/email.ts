// メールアドレスの扱い

export const isEmail = (s: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s) && s.length <= 254;

/**
 * SMTP のコマンド（MAIL FROM・RCPT TO）にそのまま入れられるアドレスか。表示できる ASCII だけで @ が 1 つ。
 * 空白・制御文字・<> を含めない（コマンドを足させない）。日本語などを含むアドレス（SMTPUTF8 が要る）は含めない
 */
export const isSmtpAddress = (s: string) => /^[!-;=?A-~]+@[!-;=?A-~]+$/.test(s);

const graphemes = new Intl.Segmenter("ja", { granularity: "grapheme" });

/**
 * 一部を伏せた形（ab***@example.jp）。@ より前は先頭 2 文字だけ残す。短いときは丸ごと見えないよう、
 * 2 文字なら先頭 1 文字だけ残し、1 文字なら全部伏せる（a*@example.jp、*@example.jp）
 */
export const maskEmail = (email: string) => {
  const [local = "", domain = ""] = email.split("@");
  // 見た目の 1 文字（書記素）ごとに数える。絵文字や国旗のように、いくつかの符号位置でできた文字も途中で切らない
  const chars = Array.from(graphemes.segment(local), (s) => s.segment);
  const keep = Math.min(2, Math.max(0, chars.length - 1));
  return `${chars.slice(0, keep).join("")}${"*".repeat(Math.max(1, chars.length - keep))}@${domain}`;
};

/** 内部用アドレス（LINE で登録し、メールアドレスをまだ登録していない会員）か */
export const isPlaceholderEmail = (email: string) => email.endsWith("@noemail.invalid");

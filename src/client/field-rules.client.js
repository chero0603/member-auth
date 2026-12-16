// 入力欄の整形と検査（/assets/field-rules.js）。globalThis.memberAuthFields に置き、src/client/form.client.js が使う。
// サーバーの規則（src/domain/fields.ts・src/domain/kana.ts・src/domain/email.ts）と同じ結果を返す。
// 規則を変えるときは両方を直す（test/field-rules.test.ts が同じ入力の表で確かめる）
// ほかのスクリプトと名前がぶつからないよう、ブロックの中に置く
{
  const NAME_MAX = 30;
  const KANA_MAX = 30;
  const text = (value) => (typeof value === "string" ? value : "");

  const normalizeName = (value) => text(value).normalize("NFKC").trim().replace(/\s+/g, " ");

  function nameError(label, value) {
    const s = normalizeName(value);
    if (!s) return `${label}を入力してください。`;
    if (s.length > NAME_MAX) return `${label}は${NAME_MAX}文字以内で入力してください。`;
    if (/[\p{Cc}<>]/u.test(s)) return `${label}に「<」「>」や制御文字は使えません。`;
    return null;
  }

  const normalizeKana = (value) =>
    text(value)
      .normalize("NFKC")
      .replace(/[ぁ-ゖゝゞ]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) + 0x60))
      .trim()
      .replace(/\s+/g, " ");

  const KANA = /^[ァ-ヺ・ーヽヾ]+(?: [ァ-ヺ・ーヽヾ]+)*$/;

  function kanaError(label, value) {
    const s = normalizeKana(value);
    if (!s) return `${label}を入力してください。`;
    if (!KANA.test(s)) return `${label}はカタカナで入力してください。`;
    if (s.length > KANA_MAX) return `${label}は${KANA_MAX}文字以内で入力してください。`;
    return null;
  }

  const normalizeEmail = (value) => text(value).normalize("NFKC").trim().toLowerCase();
  const isEmail = (s) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s) && s.length <= 254;

  function emailError(label, value) {
    const s = normalizeEmail(value);
    if (!s) return `${label}を入力してください。`;
    if (!isEmail(s)) return `${label}は、taro@example.com のような形で入力してください。`;
    return null;
  }

  function normalizePhoneInput(value) {
    const digits = text(value)
      .replace(/[０-９]/g, (d) => String.fromCharCode(d.charCodeAt(0) - 0xfee0))
      .replace(/[\s\-‐－ー−()（）]/g, "");
    if (digits.startsWith("+81")) return `0${digits.slice(3)}`;
    if (digits.startsWith("81") && digits.length === 12) return `0${digits.slice(2)}`;
    return digits;
  }

  function phoneError(label, value) {
    const s = normalizePhoneInput(value);
    if (!s) return `${label}を入力してください。`;
    if (!/^0[789]0\d{8}$/.test(s)) return `${label}は、070・080・090 で始まる11桁の番号を入力してください。`;
    return null;
  }

  const normalizeCode = (value) => text(value).normalize("NFKC").replace(/\s+/g, "");

  function codeError(label, value) {
    const s = normalizeCode(value);
    if (!s) return `${label}を入力してください。`;
    if (!/^\d{6}$/.test(s)) return `${label}は6桁の数字で入力してください。`;
    return null;
  }

  const forbidden = /[<>\p{Cc}\p{Zl}\p{Zp}\p{Bidi_Control}]/gu;
  const graphemes = typeof Intl.Segmenter === "function" ? new Intl.Segmenter("ja") : null;
  const normalizeUsername = (value) =>
    text(value)
      .replace(/\p{Zs}+/gu, " ")
      .replace(/^ | $/g, "");
  function usernameError(label, value) {
    const s = normalizeUsername(value);
    if (s.search(forbidden) !== -1) return `${label}に「<」「>」や制御文字、文字の向きを変える文字は使えません。`;
    // ブラウザーの文字データがサーバーより古いと、新しい文字は未割り当て（\p{Cn}）に見える。
    // 画面がサーバーより厳しくならないよう、未割り当て文字は見える文字に数え、判定は送信時にサーバーで確定する
    if (!s.replace(/[\p{Default_Ignorable_Code_Point}\p{M}\p{Z}\u2800\p{Cc}\p{Cf}\p{Co}\p{Cs}]/gu, ""))
      return `${label}に見える文字を入力してください。`;
    // 古いブラウザーで絵文字を誤って数えないよう、文字数だけは送信時にサーバーで確かめる。
    if (!graphemes) return null;
    let count = 0;
    for (const _ of graphemes.segment(s)) {
      if (++count > NAME_MAX) return `${label}は30文字以内で入力してください。`;
    }
    return null;
  }
  const RULES = {
    username: [normalizeUsername, usernameError],
    name: [normalizeName, nameError],
    kana: [normalizeKana, kanaError],
    email: [normalizeEmail, emailError],
    phone: [normalizePhoneInput, phoneError],
    code: [normalizeCode, codeError],
  };

  globalThis.memberAuthFields = {
    /** 欄の種類（data-rule）ごとの整形。知らない種類は、そのまま返す */
    normalizeField: (rule, value) => (RULES[rule] ? RULES[rule][0](value) : text(value)),
    /** 欄の種類ごとの誤りの文（label は欄の名前）。受け付けるなら null */
    fieldError: (rule, label, value) => (RULES[rule] ? RULES[rule][1](label, value) : null),
  };
}

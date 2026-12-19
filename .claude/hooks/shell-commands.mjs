// 実行も変数展開もせず、単純コマンドの引数とリダイレクト先を取り出す。
// 引用中でも実行されるコマンド置換は独立に調べる。
export function inspectShell(source, check, expansionsOnly = false) {
  let i = 0;
  function substitution() {
    if (source.startsWith("$(", i)) {
      i += 2;
      scan(")");
    } else if (source[i] === "`") {
      i++;
      scan("`");
    } else return false;
    return true;
  }

  function scan(end) {
    let words = [],
      files = [];
    const documents = [];
    let redirect = "";
    function flush() {
      check(words, files);
      words = [];
      files = [];
      redirect = "";
    }
    function bodies() {
      for (const { delimiter, strip, quoted } of documents) {
        const start = i;
        while (i < source.length) {
          const newline = source.indexOf("\n", i);
          const line = source.slice(i, newline < 0 ? source.length : newline);
          if ((strip ? line.replace(/^\t+/, "") : line) === delimiter) break;
          i += line.length + 1;
        }
        const body = source.slice(start, i);
        i += source.slice(i).split("\n", 1)[0].length + 1;
        if (!quoted) inspectShell(body, check, true);
        if (wordsAreShell) inspectShell(body, check);
      }
      documents.length = 0;
    }
    let wordsAreShell = false;
    while (i < source.length) {
      const c = source[i];
      if (c === end) {
        i++;
        break;
      }
      if (c === "#") {
        while (i < source.length && source[i] !== "\n") i++;
      } else if (";&|\n()".includes(c)) {
        i++;
        if (documents.length && words.some(isShell)) wordsAreShell = true;
        flush();
        if (c === "(") scan(")");
        if (c === "\n") {
          bodies();
          wordsAreShell = false;
        }
      } else if (/\s/.test(c)) i++;
      else if (c === "<" || c === ">") {
        redirect = /^(?:<<<|<<-?|>>?|<)/.exec(source.slice(i))[0];
        i += redirect.length;
      } else {
        const start = i;
        let word = "",
          quote = "";
        while (i < source.length) {
          const ch = source[i];
          if (!quote && (ch === end || /[\s;&|()<>]/.test(ch))) break;
          if (ch === quote) quote = "";
          else if (!quote && (ch === "'" || ch === '"')) quote = ch;
          else if (quote !== "'" && ch === "\\") {
            i++;
            if (source[i] !== "\n") word += source[i] ?? "";
          } else if (quote !== "'" && substitution()) {
            word += "$";
            continue;
          } else word += ch;
          i++;
        }
        if (redirect === "<<" || redirect === "<<-")
          documents.push({ delimiter: word, strip: redirect === "<<-", quoted: source.slice(start, i) !== word });
        else if (redirect === "<<<") {
          if (words.some(isShell)) inspectShell(word, check);
        } else if (redirect) files.push(word);
        else if (word || source.slice(start, i) !== "\\\n") words.push(word);
        redirect = "";
      }
    }
    flush();
  }
  // ヒアドキュメントの本文では引用符も通常の文字。
  if (expansionsOnly) {
    while (i < source.length) {
      if (source[i] === "\\") i += 2;
      else if (!substitution()) i++;
    }
  } else scan();
}

export const isShell = (word) => /^(?:.*\/)?(?:ba|da|z|k)?sh$/.test(word);

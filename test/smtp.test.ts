// SMTP でのメール送信（src/infra/mail.ts の MAIL_TRANSPORT=smtp）。ソケット（cloudflare:sockets の connect）を、
// 決まった応答を返す偽の SMTP サーバーに差し替える
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, mock, test } from "node:test";
import type { AppConfig, Secrets } from "../src/config.ts";
import { newDeviceMail, otpMail } from "../src/domain/mail.ts";
import { sendCodeMail, sendMail } from "../src/infra/mail.ts";
import { type Connect, sendSmtp } from "../src/infra/smtp.ts";
import { appConfig } from "./helpers.ts";

const PASSWORD = "smtp-secret-value";
const USER = "no-reply@example.jp";
const secrets: Secrets = {
  authSecret: "x".repeat(32),
  line: undefined,
  google: undefined,
  ses: undefined,
  smtp: { user: USER, password: PASSWORD },
  turnstileSecretKey: undefined,
};
const smtpConfig = (port: number, security: "tls" | "starttls"): AppConfig =>
  appConfig({
    mail: { transport: "smtp", host: "sv1234.example-server.jp", port, security, from: "no-reply@example.jp" },
  });
const TLS = smtpConfig(465, "tls");
const STARTTLS = smtpConfig(587, "starttls");
const TO = "taro@example.jp";
const mail = otpMail(TLS, TO, "123456", "sign-in");

/** 偽のサーバーの振る舞い。replies はコマンド（EHLO・AUTH・MAIL・RCPT・DATA など）ごとの応答の差し替え */
type Behavior = {
  starttls?: boolean;
  replies?: Record<string, string>;
  /** STARTTLS の 220 に続けて、同じ平文のまま送るもの */
  afterStartTls?: string;
  /** 接続を受けたまま何も返さない */
  silent?: boolean;
  /** 接続を断る */
  refuse?: boolean;
  /** close() が終わらない（閉じる処理が止まったソケット） */
  stuckClose?: boolean;
  /** STARTTLS で切り替えたソケットが読めない（証明書の検証の失敗など） */
  brokenTls?: boolean;
  /** QUIT に応答しない */
  silentQuit?: boolean;
  /** 最初の応答（既定は 220 …）。届く単位ごとに区切る。文字列でないものは、そのまま流す */
  greeting?: unknown[];
  /** 最初の応答の後に、サーバーから接続を切る */
  hangUp?: boolean;
  /** 接続が終わらない */
  stuckOpen?: boolean;
};

type Session = {
  address: SocketAddress;
  options: SocketOptions;
  /** 受けたコマンドと、そのとき暗号化していたか */
  commands: { line: string; tls: boolean }[];
  /** DATA で受けたメール（行は CRLF でつなぐ） */
  data: string;
  /** 受けたバイト列のすべて（パスワードが漏れていないかを見る） */
  written: string;
  closed: boolean;
  /** STARTTLS で、証明書を確かめる名前として渡されたもの */
  tlsHostname?: string | undefined;
};

const encoder = new TextEncoder();
/** base64 を UTF-8 の文字列に読み戻す */
const fromBase64 = (b64: string) => new TextDecoder().decode(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)));
const toBase64 = (text: string) => btoa(String.fromCharCode(...encoder.encode(text)));

/** 偽の SMTP サーバーにつなぐ connect と、受けた接続の記録を返す */
function smtpServer(behavior: Behavior = {}): { connect: Connect; sessions: Session[] } {
  const sessions: Session[] = [];
  const connect: Connect = (address, options) => {
    const session: Session = { address, options, commands: [], data: "", written: "", closed: false };
    sessions.push(session);
    return fakeSocket(session, behavior, options.secureTransport === "on", true);
  };
  return { connect, sessions };
}

function fakeSocket(session: Session, behavior: Behavior, tls: boolean, first: boolean): Socket {
  /** 応答しない設定（silent、応答を空にした差し替え）に当たったか */
  let mute = behavior.silent === true;
  let ended = false;
  let toClient: ReadableStreamDefaultController<unknown> | undefined;
  // 応答は、コマンドを受けたその場で積む。積んだものが無いのに読まれたら、もう応答は来ない（highWaterMark が 0 なので、
  // pull は、読まれていて積んだものが無いときにだけ呼ばれる）。応答しない設定なら、時間の上限まで時を進める。そうでなければ、
  // 来ないコマンドを待ち続けない実際のサーバーと同じく、接続を切る。どちらも、送る側が待ち続ける誤りを、本物の時間を待たずに
  // 失敗にする
  const readable = new ReadableStream<unknown>(
    {
      start: (c) => {
        toClient = c;
      },
      pull: () => {
        if (mute) expire();
        else end();
      },
    },
    { highWaterMark: 0 },
  );
  const end = () => {
    if (!ended) toClient?.close();
    ended = true;
  };
  const push = (chunk: unknown) => {
    if (!ended) toClient?.enqueue(chunk);
  };
  const send = (text: string) => push(encoder.encode(text));
  const decoder = new TextDecoder();
  let buffer = "";
  let inData = false;
  const dataLines: string[] = [];

  // 差し替えが空の文字列なら、応答しない
  const reply = (verb: string, fallback: string) => {
    const text = behavior.replies?.[verb] ?? fallback;
    if (text === "") mute = true;
    else send(`${text}\r\n`);
  };
  const onCommand = (line: string) => {
    session.commands.push({ line, tls });
    const verb = (line.split(" ", 1)[0] ?? "").toUpperCase();
    switch (verb) {
      case "EHLO": {
        const starttls = !tls && behavior.starttls !== false ? ["250-STARTTLS"] : [];
        return reply(
          "EHLO",
          ["250-sv1234.example-server.jp", ...starttls, "250-AUTH PLAIN LOGIN", "250 8BITMIME"].join("\r\n"),
        );
      }
      case "STARTTLS":
        return send(
          `${behavior.replies?.["STARTTLS"] ?? "220 2.0.0 Ready to start TLS"}\r\n${behavior.afterStartTls ?? ""}`,
        );
      case "AUTH":
        return reply("AUTH", "235 2.7.0 Authentication successful");
      case "MAIL":
        return reply("MAIL", "250 2.1.0 Ok");
      case "RCPT":
        return reply("RCPT", "250 2.1.5 Ok");
      case "DATA":
        inData = true;
        return reply("DATA", "354 End data with <CR><LF>.<CR><LF>");
      case "QUIT":
        return behavior.silentQuit ? undefined : reply("QUIT", "221 2.0.0 Bye");
      default:
        return reply(verb, "502 5.5.2 Error: command not recognized");
    }
  };
  const onLine = (line: string) => {
    if (!inData) return onCommand(line);
    if (line !== ".") return void dataLines.push(line);
    inData = false;
    session.data = dataLines.join("\r\n");
    reply("END", "250 2.0.0 Ok: queued as ABC123");
  };

  const writable = new WritableStream<Uint8Array>({
    write(chunk) {
      const text = decoder.decode(chunk, { stream: true });
      session.written += text;
      buffer += text;
      for (let i = buffer.indexOf("\r\n"); i >= 0; i = buffer.indexOf("\r\n")) {
        const line = buffer.slice(0, i);
        buffer = buffer.slice(i + 2);
        if (!behavior.silent) onLine(line);
      }
    },
  });
  if (first && !behavior.silent && !behavior.refuse) {
    for (const part of behavior.greeting ?? ["220 sv1234.example-server.jp ESMTP\r\n"]) {
      if (typeof part === "string") send(part);
      else push(part);
    }
    if (behavior.hangUp) end();
  }
  const opened = () => {
    if (behavior.stuckOpen) {
      // つながるのを待ち始めたら、時間の上限まで時を進める
      queueMicrotask(expire);
      return new Promise<SocketInfo>(() => {});
    }
    return behavior.refuse ? Promise.reject(new Error("connection refused")) : Promise.resolve({});
  };

  return {
    readable,
    writable,
    closed: Promise.resolve(),
    opened: opened(),
    upgraded: !first,
    secureTransport: tls ? "on" : "starttls",
    protocol: "tcp",
    // 実際のソケットと同じく、読まれていない受信があっても強制的に閉じる
    close: () => {
      session.closed = true;
      if (!ended) toClient?.error(new Error("closed"));
      ended = true;
      if (behavior.stuckClose) return new Promise<void>(() => {});
      return Promise.resolve();
    },
    startTls: (options) => {
      // 実際のソケットと同じく、読み書きの途中では切り替えられない
      assert.deepEqual([readable.locked, writable.locked], [false, false], "読み書きを手放していない");
      session.tlsHostname = options?.expectedServerHostname;
      const upgraded = fakeSocket(session, behavior, true, false);
      if (!behavior.brokenTls) return upgraded;
      const untrusted = new ReadableStream<Uint8Array>({
        start: (c) => c.error(new Error("TLS peer's certificate is not trusted")),
      });
      return { ...upgraded, readable: untrusted };
    },
  };
}

/** 受けたメールを見出しと本文に分ける。見出しの折り返しはつなぎ、RFC 2047 の語と base64 の本文を読み戻す */
function parse(data: string) {
  const blank = data.indexOf("\r\n\r\n");
  const rawHeaders = data.slice(0, blank).split("\r\n");
  const headers = new Map<string, string>();
  let last = "";
  for (const line of rawHeaders) {
    if (/^[ \t]/.test(line)) {
      headers.set(last, `${headers.get(last) ?? ""}${line}`);
    } else {
      const i = line.indexOf(":");
      last = line.slice(0, i).toLowerCase();
      headers.set(last, line.slice(i + 1).trim());
    }
  }
  const decodeWords = (value: string) =>
    value
      .replace(/\?=\s+=\?/g, "?==?")
      .replace(/=\?UTF-8\?B\?([A-Za-z0-9+/=]+)\?=/gi, (_, b64: string) => fromBase64(b64));
  const body = fromBase64(data.slice(blank + 4).replace(/\r\n/g, ""));
  return { rawHeaders, headers, decodeWords, body };
}

const commandsOf = (s: Session | undefined) => (s?.commands ?? []).map((c) => c.line.split(" ", 1)[0]);

/** 時間の上限（AbortSignal.timeout）に求められた時間（テストごと） */
let requested: number[] = [];
/** 時間の上限まで時を進める（偽のサーバーが、送る側が待ったまま止まったと分かったときに呼ぶ） */
let expire = () => {};

// 時間の上限は本物の時計を使わず、偽のサーバーが時を進めたときにだけ切れる（テストは本物の時間を待たない）
beforeEach(() => {
  requested = [];
  mock.method(AbortSignal, "timeout", (ms: number) => {
    requested.push(ms);
    const controller = new AbortController();
    expire = () => controller.abort(new DOMException("The operation was aborted due to timeout", "TimeoutError"));
    return controller.signal;
  });
});
afterEach(() => mock.restoreAll());

// 送る側が応答を待ち続ける誤り（時間の上限を競わせない、など）でも、本物の時間は進まないので、テストの全体に時間の上限をかけ、
// 残りのテストを止める
describe("SMTP での送信", { timeout: 10_000 }, () => {
  test("465 番: 最初から TLS でつなぎ、認証してから送信元・宛先・本文を送り、接続を閉じる", async () => {
    const { connect, sessions } = smtpServer();
    await sendCodeMail(TLS, secrets, mail, connect);

    const [s] = sessions;
    assert.equal(sessions.length, 1);
    assert.deepEqual(s?.address, { hostname: "sv1234.example-server.jp", port: 465 });
    assert.deepEqual(s?.options, { secureTransport: "on", allowHalfOpen: false });
    assert.deepEqual(
      s?.commands.map((c) => c.line.replace(/^AUTH PLAIN .*/, "AUTH PLAIN …")),
      ["EHLO example.jp", "AUTH PLAIN …", `MAIL FROM:<no-reply@example.jp>`, `RCPT TO:<${TO}>`, "DATA", "QUIT"],
    );
    const auth = s?.commands.find((c) => c.line.startsWith("AUTH PLAIN "))?.line.slice("AUTH PLAIN ".length) ?? "";
    assert.equal(fromBase64(auth), `\0${USER}\0${PASSWORD}`);
    assert.ok(s?.closed, "送ったら接続を閉じる");
  });

  test("587 番: STARTTLS に切り替えてから、もう一度 EHLO して認証する（パスワードは暗号化した接続でだけ送る）", async () => {
    const { connect, sessions } = smtpServer();
    await sendCodeMail(STARTTLS, secrets, mail, connect);

    const [s] = sessions;
    assert.equal(s?.options.secureTransport, "starttls");
    assert.equal(s?.tlsHostname, "sv1234.example-server.jp", "証明書は SMTP_HOST の名前で確かめる");
    assert.deepEqual(
      s?.commands.map((c) => [c.line.split(" ", 1)[0], c.tls]),
      [
        ["EHLO", false],
        ["STARTTLS", false],
        ["EHLO", true],
        ["AUTH", true],
        ["MAIL", true],
        ["RCPT", true],
        ["DATA", true],
        ["QUIT", true],
      ],
    );
  });

  test("587 番で STARTTLS に対応していないサーバーには、パスワードを送らずに失敗にする", async () => {
    const { connect, sessions } = smtpServer({ starttls: false });
    await assert.rejects(sendCodeMail(STARTTLS, secrets, mail, connect), {
      message: "SMTP の送信に失敗しました（STARTTLS に対応していません）",
    });
    const [s] = sessions;
    assert.deepEqual(commandsOf(s), ["EHLO"]);
    assert.doesNotMatch(s?.written ?? "", /AUTH/);
    assert.ok(!(s?.written ?? "").includes(toBase64(`\0${USER}\0${PASSWORD}`)));
    assert.ok(s?.closed);
  });

  test("STARTTLS の応答に続けて平文のまま送られたもの（暗号化の前に差し込まれた応答）があれば、認証せずに失敗にする", async () => {
    const { connect, sessions } = smtpServer({ afterStartTls: "250 2.0.0 injected\r\n" });
    await assert.rejects(sendCodeMail(STARTTLS, secrets, mail, connect), /SMTP の送信に失敗しました（STARTTLS/);
    assert.deepEqual(commandsOf(sessions[0]), ["EHLO", "STARTTLS"]);
  });

  test("件名・本文・差出人の表示名の日本語を UTF-8 で送り、読み戻すと元の文字列になる。Date・Message-ID・MIME-Version を付ける", async () => {
    const { connect, sessions } = smtpServer();
    // 件名が長い通知メール（RFC 2047 の語を折り返す）
    const notice = newDeviceMail(TLS, TO, "2026年12月12日 9:00", "iPhone の Safari", "東京都");
    await sendMail(TLS, secrets, notice, connect);

    const { rawHeaders, headers, decodeWords, body } = parse(sessions[0]?.data ?? "");
    assert.equal(decodeWords(headers.get("subject") ?? ""), notice.subject);
    assert.equal(decodeWords(headers.get("from") ?? ""), "テスト会員 <no-reply@example.jp>");
    assert.equal(headers.get("to"), `<${TO}>`);
    assert.equal(body, notice.text.replace(/\n/g, "\r\n"));
    assert.equal(headers.get("mime-version"), "1.0");
    assert.equal(headers.get("content-type"), "text/plain; charset=UTF-8");
    assert.equal(headers.get("content-transfer-encoding"), "base64");
    assert.match(headers.get("date") ?? "", /^[A-Z][a-z]{2}, \d{2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2}:\d{2} \+0000$/);
    assert.match(headers.get("message-id") ?? "", /^<[^<>@\s]+@example\.jp>$/);
    for (const line of rawHeaders) assert.ok(line.length <= 78, `見出しの 1 行が長い: ${line}`);
    for (const word of (headers.get("subject") ?? "").match(/=\?[^?]+\?B\?[^?]*\?=/g) ?? []) {
      assert.ok(word.length <= 75, `RFC 2047 の語が長い: ${word}`);
    }
  });

  test("宛先に改行や <> が入っていれば、つながずに失敗にする（コマンドを足させない）", async () => {
    for (const to of [
      `${TO}\r\nRCPT TO:<evil@example.com>`,
      `${TO}>\r\nRCPT TO:<evil@example.com`,
      "taro@exa mple.jp",
    ]) {
      const { connect, sessions } = smtpServer();
      const message = "SMTP の送信に失敗しました（アドレスの形が正しくありません）";
      await assert.rejects(sendCodeMail(TLS, secrets, { ...mail, to }, connect), { message }, to);
      assert.equal(sessions.length, 0, to);
    }
  });

  test("件名に改行が入っていても、見出しは増えない", async () => {
    const { connect, sessions } = smtpServer();
    await sendCodeMail(TLS, secrets, { ...mail, subject: "件名\r\nBcc: evil@example.com" }, connect);
    const { rawHeaders } = parse(sessions[0]?.data ?? "");
    assert.ok(!rawHeaders.some((line) => /^bcc:/i.test(line)), rawHeaders.join("\n"));
    assert.ok(!(sessions[0]?.written ?? "").includes("evil@example.com"));
  });

  test("送れなかったときの誤りの文には、段階と応答コードだけを入れる（サーバーの文に入った宛先と、パスワードは入れない）", async () => {
    const cases: [Record<string, string>, RegExp][] = [
      [
        { RCPT: `550 5.1.1 <${TO}>: Recipient address rejected: User unknown in virtual mailbox table` },
        /（宛先 550 5\.1\.1）$/,
      ],
      [{ AUTH: `535 5.7.8 Error: authentication failed: ${PASSWORD}` }, /（認証 535 5\.7\.8）$/],
      [{ MAIL: "553 sender rejected" }, /（送信元 553）$/],
      [{ END: `554 5.7.1 Message rejected for ${TO}` }, /（本文 554 5\.7\.1）$/],
    ];
    for (const [replies, expected] of cases) {
      const { connect } = smtpServer({ replies });
      const message = await sendCodeMail(TLS, secrets, mail, connect).then(
        () => assert.fail("送信の失敗を誤りにしていない"),
        (e: unknown) => (e instanceof Error ? e.message : String(e)),
      );
      assert.match(message, /^SMTP の送信に失敗しました/);
      assert.match(message, expected);
      assert.doesNotMatch(message, /taro@example\.jp|Recipient|authentication|rejected/);
      assert.ok(!message.includes(PASSWORD));
    }
  });

  test("4xx（送信数の上限など）でも送り直さない。通知メールも接続は 1 回だけ", async () => {
    const { connect, sessions } = smtpServer({ replies: { RCPT: "451 4.7.1 Too many messages, try again later" } });
    await assert.rejects(sendMail(TLS, secrets, mail, connect), /（宛先 451 4\.7\.1）$/);
    assert.equal(sessions.length, 1);
    assert.ok(sessions[0]?.closed);
  });

  test("つながらなければ、接続の段階で失敗にする", async () => {
    const { connect } = smtpServer({ refuse: true });
    await assert.rejects(sendCodeMail(TLS, secrets, mail, connect), (e: unknown) => {
      assert.ok(e instanceof Error && e.cause instanceof Error);
      assert.deepEqual([e.message, e.cause.message], ["SMTP の送信に失敗しました（接続）", "connection refused"]);
      return true;
    });
  });

  test("接続を閉じる処理が終わらなくても、送信は終わる（閉じるのを待たない）", { timeout: 2000 }, async () => {
    const { connect, sessions } = smtpServer({ stuckClose: true });
    await sendCodeMail(TLS, secrets, mail, connect);
    assert.ok(sessions[0]?.closed);
    const failing = smtpServer({ stuckClose: true, replies: { RCPT: "550 5.1.1 rejected" } });
    await assert.rejects(sendCodeMail(TLS, secrets, mail, failing.connect), /（宛先 550 5\.1\.1）$/);
  });

  /** 時間切れの誤り。誤りの文には段階を入れ（ログで、どこで止まったかを見分けるため）、時間切れの誤りは cause に入れる */
  const timedOutAt = (stage: string) => (e: unknown) =>
    e instanceof Error &&
    e.message === `SMTP の送信に失敗しました（${stage}: 時間切れ）` &&
    e.cause instanceof Error &&
    e.cause.name === "TimeoutError";

  test("認証の応答が来ないまま時間切れになったら、誤りの文に、止まった段階（認証）を入れる", {
    timeout: 2000,
  }, async () => {
    const { connect } = smtpServer({ replies: { AUTH: "" } });
    await assert.rejects(sendCodeMail(TLS, secrets, mail, connect), timedOutAt("認証"));
  });

  test("STARTTLS で切り替えたソケットが読めなければ（証明書の検証の失敗など）、誤りの文に段階を入れ、元の誤りは cause に入れる", async () => {
    const { connect, sessions } = smtpServer({ brokenTls: true });
    const error = await sendCodeMail(STARTTLS, secrets, mail, connect).then(
      () => assert.fail("送信の失敗を誤りにしていない"),
      (e: unknown) => e,
    );
    assert.ok(error instanceof Error);
    assert.equal(error.message, "SMTP の送信に失敗しました（TLS の後の EHLO）");
    assert.ok(error.cause instanceof Error && /certificate/.test(error.cause.message));
    assert.ok(!commandsOf(sessions[0]).includes("AUTH"), "認証は送らない");
  });

  test("確認コードのメールは、サーバーが応答しなければ 5 秒で打ち切って、送れなかったことにする", {
    timeout: 2000,
  }, async () => {
    const { connect, sessions } = smtpServer({ silent: true });
    await assert.rejects(sendCodeMail(TLS, secrets, mail, connect), timedOutAt("接続"));
    assert.deepEqual(requested, [5000]);
    assert.ok(sessions[0]?.closed);
  });

  test("通知メールも、サーバーが応答しなければ 30 秒で打ち切る（画面は待たないが、止まり続けないように）", {
    timeout: 2000,
  }, async () => {
    const { connect, sessions } = smtpServer({ silent: true });
    await assert.rejects(sendMail(TLS, secrets, mail, connect), timedOutAt("接続"));
    assert.deepEqual(requested, [30_000]);
    assert.ok(sessions[0]?.closed);
  });

  test("メールを受け付けられたら、QUIT に応答が無くても、送れたことにする", { timeout: 2000 }, async () => {
    const { connect, sessions } = smtpServer({ silentQuit: true });
    await sendCodeMail(TLS, secrets, mail, connect);
    assert.equal(commandsOf(sessions[0]).at(-1), "QUIT");
    assert.ok(sessions[0]?.closed);
  });

  /** 送って、失敗の文を返す。送れたら null */
  async function failureWith(behavior: Behavior, config = TLS): Promise<string | null> {
    return sendCodeMail(config, secrets, mail, smtpServer(behavior).connect).then(
      () => null,
      (e: unknown) => (e instanceof Error ? e.message : String(e)),
    );
  }
  const failed = (detail: string) => `SMTP の送信に失敗しました（${detail}）`;

  test("応答は、途中で区切れて届いても 1 行にそろえて読む。コードだけの応答も読む", async () => {
    assert.equal(await failureWith({ greeting: ["2", "20 sv", "1234\r", "\n"] }), null);
    assert.equal(await failureWith({ greeting: ["220-一行目\r\n220 二行目\r\n"] }), null);
    assert.equal(await failureWith({ replies: { MAIL: "250" } }), null);
  });

  test("応答の形が正しくなければ、失敗にする", { timeout: 2000 }, async () => {
    for (const line of ["x220 ready", "920 ready", "ready", "", "220 a\nb"]) {
      const message = await failureWith({ greeting: [`${line}\r\n`] });
      assert.equal(message, failed("接続: 応答の形が正しくありません"), line);
    }
    assert.equal(await failureWith({ greeting: [{}] }), failed("接続: 応答を読めません"));
  });

  test("応答が終わらないサーバーでは、1 行 4096 文字・100 行で打ち切る", { timeout: 2000 }, async () => {
    const line = "220 ".padEnd(4096, "x");
    assert.equal(await failureWith({ greeting: [line, "\r\n"] }), null);
    assert.equal(await failureWith({ greeting: [`${line}x`, "\r\n"] }), failed("接続: 応答が長すぎます"));
    const lines = (n: number) => `${"220-x\r\n".repeat(n - 1)}220 x\r\n`;
    assert.equal(await failureWith({ greeting: [lines(100)] }), null);
    assert.equal(await failureWith({ greeting: [lines(101)] }), failed("接続: 応答の形が正しくありません"));
  });

  test("応答の文字が途中で分かれて届いても、つないで 1 文字と数える", { timeout: 2000 }, async () => {
    // 「あ」は 3 バイト。1 バイト目と残りが分かれて届く
    const [head, tail] = [Uint8Array.of(0xe3), Uint8Array.of(0x81, 0x82)];
    assert.equal(await failureWith({ greeting: ["220 ".padEnd(4095, "x"), head, tail, "\r\n"] }), null);
  });

  test("サーバーが接続を切ったら、失敗にする", { timeout: 2000 }, async () => {
    assert.equal(await failureWith({ greeting: ["220 re"], hangUp: true }), failed("接続: 接続が切れました"));
  });

  test("つながるのを待つあいだの時間切れも、接続の段階の失敗にする", { timeout: 2000 }, async () => {
    await assert.rejects(sendCodeMail(TLS, secrets, mail, smtpServer({ stuckOpen: true }).connect), timedOutAt("接続"));
  });

  test("始める前に時間の上限が切れていれば、つながない", async () => {
    const { connect, sessions } = smtpServer();
    assert.ok(TLS.mail.transport === "smtp" && secrets.smtp);
    const reason = new Error("もう時間切れ");
    await assert.rejects(sendSmtp(TLS, TLS.mail, secrets.smtp, mail, connect, AbortSignal.abort(reason)), reason);
    assert.equal(sessions.length, 0);
  });

  test("AUTH PLAIN に対応していると答えたサーバーにだけ、パスワードを送る", async () => {
    const ehlo = (...lines: string[]) => ["250-sv1234", ...lines.map((l) => `250-${l}`), "250 8BITMIME"].join("\r\n");
    for (const line of ["AUTH PLAIN", "AUTH=LOGIN PLAIN", "AUTH=PLAIN", "auth login plain"]) {
      assert.equal(await failureWith({ replies: { EHLO: ehlo(line) } }), null, line);
    }
    for (const reply of [
      ehlo(),
      ehlo("AUTH LOGIN"),
      ehlo("XAUTH PLAIN"),
      ehlo("SIZE PLAIN"),
      ehlo("AUTH PLAINTEXT"),
      "250-AUTH PLAIN\r\n250 8BITMIME",
    ]) {
      const { connect, sessions } = smtpServer({ replies: { EHLO: reply } });
      await assert.rejects(
        sendCodeMail(TLS, secrets, mail, connect),
        { message: failed("認証: PLAIN に対応していません") },
        reply,
      );
      assert.deepEqual(commandsOf(sessions[0]), ["EHLO"]);
    }
  });

  test("断られた段階と応答コードを、誤りの文に入れる。拡張ステータスコードは、応答の文の先頭にあるときだけ", async () => {
    for (const [replies, detail] of [
      [{ EHLO: "502 5.5.1 x" }, "EHLO 502 5.5.1"],
      [{ DATA: "451 4.3.0 x" }, "本文 451 4.3.0"],
      [{ RCPT: "550 5.100.200 x" }, "宛先 550 5.100.200"],
      [{ RCPT: "550 5.1.1" }, "宛先 550 5.1.1"],
      [{ RCPT: "550 5.1.1x" }, "宛先 550"],
      [{ RCPT: `550 ${TO} 5.1.1 x` }, "宛先 550"],
    ] as const) {
      assert.equal(await failureWith({ replies }), failed(detail));
    }
    assert.equal(await failureWith({ replies: { STARTTLS: "454 4.7.0 x" } }, STARTTLS), failed("STARTTLS 454 4.7.0"));
  });

  test("本文は 76 文字ごとに折り返し、最後に余分な改行を付けない。件名は、42 バイトまでは 1 語にし、空なら空のまま", async () => {
    const send = async (over: object) => {
      const { connect, sessions } = smtpServer();
      await sendCodeMail(TLS, secrets, { ...mail, ...over }, connect);
      const data = sessions[0]?.data ?? "";
      const at = data.indexOf("\r\n\r\n");
      return { header: data.slice(0, at), body: data.slice(at + 4).split("\r\n") };
    };
    // 57 バイトで、ちょうど 76 文字になる
    for (const [bytes, lengths] of [
      [57, [76]],
      [114, [76, 76]],
      [115, [76, 76, 4]],
    ] as const) {
      assert.deepEqual(
        (await send({ text: "a".repeat(bytes) })).body.map((l) => l.length),
        lengths,
      );
    }
    const words = async (subject: string) =>
      (await send({ subject })).header.match(/^Subject: (.*(?:\r\n .*)*)$/m)?.[1];
    assert.equal(await words("あ".repeat(14)), `=?UTF-8?B?${toBase64("あ".repeat(14))}?=`);
    assert.equal((await words("あ".repeat(15)))?.split("\r\n ").length, 2);
    assert.equal(await words(""), "");
  });
});

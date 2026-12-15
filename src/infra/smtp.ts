// SMTP でのメール送信（MAIL_TRANSPORT=smtp。レンタルサーバーのメールアカウントなど。呼ぶのは src/infra/mail.ts）。
// 宛先 1 件、本文はテキストだけの最小限。465 番は最初から TLS、587 番は STARTTLS に切り替えてから、AUTH PLAIN で認証して送る
// （どちらにするかは src/config.ts の smtpSettings が決める）。送り直しはしない（4xx は送信数の上限のことが多く、送り直すと悪化するため）。
// 誤りの文はログに出るので、段階と応答コードだけを入れ、サーバーの応答の文（宛先が入りうる）とパスワードは入れない
import type { AppConfig, SmtpSettings } from "../config.ts";
import { isSmtpAddress } from "../domain/email.ts";
import type { Mail } from "../domain/mail.ts";

/** ソケットを開く関数（cloudflare:sockets の connect）。合成（src/app.ts・src/infra/auth.ts）から渡す */
export type Connect = (address: SocketAddress, options: SocketOptions) => Socket;

type Credentials = { user: string; password: string };

/** 応答（複数行の応答は 1 件にまとめる）。lines は応答コードより後ろの文 */
type Reply = { code: number; lines: string[] };

/** 読み書きの途中の接続。STARTTLS のあとは、新しいソケットで作り直す */
type Line = {
  write: (line: string) => Promise<void>;
  command: (line: string, stage: string, expected: number[]) => Promise<Reply>;
  expect: (stage: string, expected: number[]) => Promise<Reply>;
  /** 応答を読み終えたあとに、まだ読んでいない受信が残っているか */
  pending: () => boolean;
  release: () => void;
};

const SECURE_TRANSPORT = { tls: "on", starttls: "starttls", none: "off" } as const;
/** 1 行・1 応答の上限。応答が止まらないサーバーで、読み続けないようにする */
const MAX_LINE = 4096;
const MAX_REPLY_LINES = 100;

const encoder = new TextEncoder();

/** 段階を入れた送信の失敗。元の誤り（実行環境のソケットの誤り、時間切れ）は cause に入れ、誤りの文には入れない */
class SmtpFailure extends Error {}

const failure = (detail: string, cause?: unknown) =>
  new SmtpFailure(`SMTP の送信に失敗しました（${detail}）`, cause === undefined ? undefined : { cause });

/** やり取りの途中の状態。stage は今の段階（時間切れやソケットの誤りのときに、誤りの文に入れる） */
type State = { socket: Socket; stage: string };

/** 失敗した段階と応答コード。拡張ステータスコード（5.1.1 など）があれば添える。応答の文そのものは入れない */
function rejected(stage: string, reply: Reply): Error {
  const enhanced = (reply.lines[0] ?? "").match(/^([245]\.[0-9]{1,3}\.[0-9]{1,3})(?: |$)/)?.[1];
  return failure(`${stage} ${reply.code}${enhanced ? ` ${enhanced}` : ""}`);
}

const base64 = (text: string) => {
  let binary = "";
  for (const byte of encoder.encode(text)) binary += String.fromCharCode(byte);
  return btoa(binary);
};

/**
 * 見出しに入れる日本語（RFC 2047 の B 方式、UTF-8）。1 語は 75 文字まで（42 バイトを base64 にすると 56 文字）、
 * 文字の途中で切らず、語ごとに折り返す。改行も符号にするので、見出しを足されない
 */
function encodeWords(text: string): string {
  const words: string[] = [];
  let chunk = "";
  for (const char of text) {
    if (encoder.encode(chunk + char).length > 42) {
      words.push(chunk);
      chunk = "";
    }
    chunk += char;
  }
  if (chunk) words.push(chunk);
  return words.map((w) => `=?UTF-8?B?${base64(w)}?=`).join("\r\n ");
}

/** DATA で送るメール。本文は UTF-8 を base64 にする（行頭の . や 8bit の扱いをサーバーに頼らない） */
function message(config: AppConfig, from: string, to: string, mail: Mail): string {
  const domain = from.slice(from.indexOf("@") + 1);
  const body = base64(mail.text.replace(/\r?\n/g, "\r\n")).replace(/.{76}(?=.)/g, "$&\r\n");
  return [
    `From: ${encodeWords(config.appName)} <${from}>`,
    `To: <${to}>`,
    `Subject: ${encodeWords(mail.subject)}`,
    `Date: ${new Date().toUTCString().replace(/GMT$/, "+0000")}`,
    `Message-ID: <${crypto.randomUUID()}@${domain}>`,
    "MIME-Version: 1.0",
    "Content-Type: text/plain; charset=UTF-8",
    "Content-Transfer-Encoding: base64",
    "",
    body,
  ].join("\r\n");
}

/** ソケットの上で、行を書き、応答を読む */
function lineOf(socket: Socket, state: State): Line {
  const reader: ReadableStreamDefaultReader<unknown> = socket.readable.getReader();
  const writer: WritableStreamDefaultWriter<unknown> = socket.writable.getWriter();
  const decoder = new TextDecoder();
  let buffer = "";

  // 読み続けるのは、ループではなく、受信を待ってからの呼び直しにする。ループの中身が抜けると、待たずに回り続けて、時間の上限
  // （signal）でも止められないため（呼び直しなら、受信を待つので、時間の上限か接続の終わりで止まる）

  /** 1 行（CRLF は除く）。行の終わりが届くまで受信を足す */
  async function readLine(stage: string): Promise<string> {
    const end = buffer.indexOf("\r\n");
    if (end >= 0) {
      const line = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      return line;
    }
    if (buffer.length > MAX_LINE) throw failure(`${stage}: 応答が長すぎます`);
    const { value, done } = await reader.read();
    if (done) throw failure(`${stage}: 接続が切れました`);
    if (!(value instanceof Uint8Array)) throw failure(`${stage}: 応答を読めません`);
    buffer += decoder.decode(value, { stream: true });
    return readLine(stage);
  }

  /** 応答の行を lines に足しながら読む。続きの行（応答コードの後ろが -）なら、次の行も読む */
  async function readReply(stage: string, lines: string[]): Promise<Reply> {
    const m = (await readLine(stage)).match(/^([2-5][0-9]{2})([ -]?)(.*)$/);
    if (!m || lines.length >= MAX_REPLY_LINES) throw failure(`${stage}: 応答の形が正しくありません`);
    lines.push(m[3] ?? "");
    return m[2] === "-" ? readReply(stage, lines) : { code: Number(m[1]), lines };
  }

  async function expect(stage: string, expected: number[]): Promise<Reply> {
    state.stage = stage;
    const reply = await readReply(stage, []);
    if (!expected.includes(reply.code)) throw rejected(stage, reply);
    return reply;
  }

  const write = (line: string) => writer.write(encoder.encode(`${line}\r\n`));
  return {
    write,
    command: async (line, stage, expected) => {
      state.stage = stage;
      await write(line);
      return expect(stage, expected);
    },
    expect,
    pending: () => buffer !== "",
    release: () => {
      reader.releaseLock();
      writer.releaseLock();
    },
  };
}

const capabilities = (ehlo: Reply) => ehlo.lines.slice(1).map((l) => l.toUpperCase());
const supportsPlain = (ehlo: Reply) =>
  capabilities(ehlo).some((c) => /^AUTH[ =]/.test(c) && c.slice(5).split(" ").includes("PLAIN"));

/**
 * STARTTLS に切り替え、暗号化したソケットを返す。証明書は SMTP_HOST の名前で確かめる。
 * 切り替えの前に届いた平文が残っていれば使わない（差し込まれた応答の対策）
 */
async function startTls(socket: Socket, host: string, line: Line, ehlo: Reply): Promise<Socket> {
  if (!capabilities(ehlo).includes("STARTTLS")) throw failure("STARTTLS に対応していません");
  await line.command("STARTTLS", "STARTTLS", [220]);
  if (line.pending()) throw failure("STARTTLS: 切り替えの前に余分な応答がありました");
  line.release();
  return socket.startTls({ expectedServerHostname: host });
}

/** 接続してから QUIT までのやり取り。STARTTLS で作り直したソケットは state.socket に入れる（閉じるため） */
async function converse(
  state: State,
  settings: SmtpSettings,
  credentials: Credentials,
  envelope: { from: string; to: string },
  data: string,
): Promise<void> {
  await state.socket.opened.catch((e: unknown) => {
    throw failure("接続", e);
  });
  let line = lineOf(state.socket, state);
  await line.expect("接続", [220]);
  const ehlo = `EHLO ${envelope.from.slice(envelope.from.indexOf("@") + 1)}`;
  let features = await line.command(ehlo, "EHLO", [250]);
  if (settings.security === "starttls") {
    state.socket = await startTls(state.socket, settings.host, line, features);
    line = lineOf(state.socket, state);
    // 証明書の検証の失敗などは、切り替えた後の最初の読み書きで分かる
    features = await line.command(ehlo, "TLS の後の EHLO", [250]);
  }
  if (!supportsPlain(features)) throw failure("認証: PLAIN に対応していません");
  await line.command(`AUTH PLAIN ${base64(`\0${credentials.user}\0${credentials.password}`)}`, "認証", [235]);
  await line.command(`MAIL FROM:<${envelope.from}>`, "送信元", [250]);
  await line.command(`RCPT TO:<${envelope.to}>`, "宛先", [250, 251]);
  await line.command("DATA", "本文", [354]);
  await line.command(`${data}\r\n.`, "本文", [250]);
  // メールは受け付けられたので、QUIT は送るだけにし、応答は待たない（応答が無くても送れたことにする）
  await line.write("QUIT");
}

/** SMTP で 1 通送る。signal が止まったら（送信の上限）、接続を閉じてその理由で失敗する */
export async function sendSmtp(
  config: AppConfig,
  settings: SmtpSettings,
  credentials: Credentials,
  mail: Mail,
  connect: Connect,
  signal: AbortSignal,
): Promise<void> {
  const envelope = { from: settings.from, to: mail.to };
  if (!isSmtpAddress(envelope.from) || !isSmtpAddress(envelope.to)) throw failure("アドレスの形が正しくありません");
  signal.throwIfAborted();
  const state = {
    stage: "接続",
    socket: connect(
      { hostname: settings.host, port: settings.port },
      { secureTransport: SECURE_TRANSPORT[settings.security], allowHalfOpen: false },
    ),
  };
  const aborted = new Promise<never>((_, reject) => {
    signal.addEventListener("abort", () => reject(failure(`${state.stage}: 時間切れ`, signal.reason)), { once: true });
  });
  try {
    await Promise.race([
      converse(state, settings, credentials, envelope, message(config, envelope.from, envelope.to, mail)).catch(
        (e: unknown) => {
          throw e instanceof SmtpFailure ? e : failure(state.stage, e);
        },
      ),
      aborted,
    ]);
  } finally {
    // 閉じるのは後片付けなので、終わるのを待たない（signal の上限を、閉じる処理も含めた送信の全体にかけるため）
    void state.socket.close().catch(() => undefined);
  }
}

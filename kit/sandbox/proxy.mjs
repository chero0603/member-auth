// 隔離環境（kit/sandbox.mjs）から外への、ただ 1 つの出口。許可リストの「ホスト:port」への CONNECT（HTTPS）だけを中継し、
// ほかの宛先・port・CONNECT 以外の要求は 403 で断る。エージェントのコンテナは外へ出られない内部ネットワークにだけつながり、
// このプロキシのコンテナだけが内部と外の両方につながる（#310）。許可するかはホスト名で決める（IP では決めない）。
// 断った宛先と通した宛先は、1 行ずつ標準出力に出す（docker logs で確かめる）。
// 使い方: node proxy.mjs <待ち受ける port> <ホスト[:port]>...   （port を書かなければ 443）
import { createServer } from "node:http";
import { connect } from "node:net";

const [port, ...hosts] = process.argv.slice(2);
/** 「ホスト:port」の形（ホストは英小文字・数字・. と -。IPv6 や利用者情報の付いた形は受けない） */
const TARGET = /^[a-z0-9.-]+:\d{1,5}$/;
const allowed = new Set(hosts.map((h) => (h.includes(":") ? h : `${h}:443`).toLowerCase()));

const server = createServer((req, res) => {
  console.log(`refuse ${req.method} ${req.url}`);
  res.writeHead(403).end();
});
server.on("connect", (req, socket, head) => {
  const target = String(req.url).toLowerCase();
  socket.on("error", () => socket.destroy());
  if (!TARGET.test(target) || !allowed.has(target)) {
    console.log(`refuse ${target}`);
    socket.end("HTTP/1.1 403 Forbidden\r\n\r\n");
    return;
  }
  const at = target.lastIndexOf(":");
  const upstream = connect(Number(target.slice(at + 1)), target.slice(0, at), () => {
    console.log(`allow ${target}`);
    socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
    if (head.length) upstream.write(head);
    upstream.pipe(socket);
    socket.pipe(upstream);
  });
  upstream.on("error", () => socket.end("HTTP/1.1 502 Bad Gateway\r\n\r\n"));
  socket.on("close", () => upstream.destroy());
});
server.on("clientError", (_, socket) => socket.destroy());
server.listen(Number(port), () => console.log(`listen ${server.address().port} ${[...allowed].join(" ")}`));

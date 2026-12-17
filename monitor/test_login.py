"""python3 monitor/test_login.py — ループバックの HTTPS だけで Cron 1 回ずつを再現。"""
import fcntl
import json
import shutil
import ssl
import subprocess
import tempfile
import threading
import time
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

TITLE = "<title>ログイン・会員登録｜テスト</title>"
SECRET = "dummy-secret"


class Page(BaseHTTPRequestHandler):
    def do_GET(self):
        self.server.calls.append((self.path, self.headers))
        case = self.server.case
        if case == "timeout":
            time.sleep(10)
            return
        self.send_response({"error": 500, "redirect": 302}.get(case, 200))
        self.send_header("Set-Cookie", "session=" + SECRET)
        if case == "redirect":
            self.send_header("Location", "/private?" + SECRET)
        title = "<title>別の画面</title>" if case == "wrong" else TITLE
        body = ("<html><head>" + title + "</head><body>ログイン・会員登録" + SECRET).encode()
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args):
        pass


class Monitor(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.dir = Path(tmp.name)
        shutil.copy(Path(__file__).with_name("login.php"), self.dir)
        subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes",
                        "-keyout", "key", "-out", "cert", "-days", "1", "-subj", "/CN=monitor.invalid",
                        "-addext", "subjectAltName=IP:127.0.0.1"],
                       cwd=self.dir, check=True, capture_output=True)
        server = ThreadingHTTPServer(("127.0.0.1", 0), Page)
        ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        ctx.load_cert_chain(self.dir / "cert", self.dir / "key")
        server.socket = ctx.wrap_socket(server.socket, server_side=True)
        server.calls = []
        self.server = server
        self.url = f"https://127.0.0.1:{server.server_port}/"
        (self.dir / "url").write_text(self.url)
        self.state = self.dir / "state.json"
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)

    def invoke(self, case="ok", *, trusted=True, heartbeat=False, code=0):
        self.server.case = case
        cmd = ["php"]
        if trusted:
            cmd += ["-d", "curl.cainfo=" + str(self.dir / "cert")]
        cmd += ["login.php"]
        if heartbeat:
            cmd.append("--heartbeat")
        result = subprocess.run(cmd, cwd=self.dir, capture_output=True, text=True, timeout=12)
        self.assertEqual(result.returncode, code)
        self.assertEqual(result.stderr, "")
        self.assertNotIn(SECRET, result.stdout)
        if self.state.exists() and code == 0:
            data = json.loads(self.state.read_text())
            self.assertEqual(set(data), {"time", "result", "failures", "alerted"})
            self.assertNotIn(SECRET, self.state.read_text())
            self.assertEqual(self.state.stat().st_mode & 0o777, 0o600)
        return result.stdout.strip()

    def test_day(self):
        cases = ["ok", "error", "ok", "error", "timeout", "wrong", "redirect", "ok"] + ["ok"] * 136
        messages = []
        for i, case in enumerate(cases):
            out = self.invoke(case)
            if out:
                messages.append((i, out))
            self.assertEqual(json.loads(self.state.read_text())["result"],
                             {"error": "http", "redirect": "http", "wrong": "title"}.get(case, case))
        self.assertEqual(messages, [(4, "login down: timeout"), (7, "login recovered")])
        self.assertEqual(len(self.server.calls), 144)
        for path, headers in self.server.calls:
            self.assertEqual(path, "/")
            for key in ["Cookie", "Authorization", "Referer"]:
                self.assertNotIn(key, headers)

    def test_stop_and_lock(self):
        self.assertEqual(self.invoke(heartbeat=True), "login monitor stale")
        self.assertEqual(self.invoke(), "")
        self.assertEqual(self.invoke(heartbeat=True), "login monitor active")
        data = json.loads(self.state.read_text())
        data["time"] -= 3600
        self.state.write_text(json.dumps(data))
        self.assertEqual(self.invoke(heartbeat=True), "login monitor stale")
        with (self.dir / "lock").open("a") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            self.assertEqual(self.invoke(), "")
        self.assertEqual(len(self.server.calls), 1)

    def test_hostname_mismatch(self):
        # 同じ証明書を信頼しても、SAN は 127.0.0.1 のみで localhost には一致しない。
        (self.dir / "url").write_text(self.url.replace("127.0.0.1", "localhost"))
        self.assertEqual(self.invoke(), "")
        self.assertEqual(self.invoke(), "login down: tls")
        self.assertEqual(self.server.calls, [])
        (self.dir / "url").write_text(self.url)
        self.assertEqual(self.invoke(), "login recovered")
        self.assertEqual(len(self.server.calls), 1)

    def test_tls_and_config(self):
        self.assertEqual(self.invoke(trusted=False), "")
        self.assertEqual(self.invoke(trusted=False), "login down: tls")
        self.assertEqual(self.invoke(), "login recovered")
        for url in [self.url.replace("https:", "http:"), self.url + "?" + SECRET,
                    self.url.replace("://", "://user:" + SECRET + "@"), self.url + "private"]:
            (self.dir / "url").write_text(url)
            self.assertEqual(self.invoke(code=1), "login monitor error")
        self.state.write_text(SECRET)
        self.assertEqual(self.invoke(heartbeat=True, code=1), "login monitor error")
        self.assertEqual(len(self.server.calls), 1)


if __name__ == "__main__":
    unittest.main()

#!/usr/bin/env python3
"""Stable redirector for DairyDirect APKs.

The APKs bake ONE permanent URL (this redirector). When the free Pinggy
tunnel rotates, only /tmp/api-tunnel-url.txt changes on this VM -- no APK
rebuild, no reinstall. Supports HTTP (API) and WebSocket upgrades.
"""
import http.client
import os
import re
import socket
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse

STATE_FILE = "/tmp/api-tunnel-url.txt"
PORT = 18081


def current_target():
    try:
        with open(STATE_FILE) as f:
            url = f.read().strip()
    except OSError:
        return None
    if not re.match(r"^https://[^/]+$", url):
        return None
    return urlparse(url)


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):
        pass

    def _proxy(self, method):
        target = current_target()
        if target is None:
            body = b'{"error":"tunnel not configured"}'
            self.send_response(502)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            if method != "HEAD":
                self.wfile.write(body)
            return
        length = int(self.headers.get("Content-Length") or 0)
        body = self.rfile.read(length) if length else None
        conn = http.client.HTTPSConnection(target.hostname, 443, timeout=120)
        headers = {k: v for k, v in self.headers.items() if k.lower() not in ("host", "connection")}
        headers["Host"] = target.hostname
        try:
            conn.request(method, self.path, body=body, headers=headers)
            resp = conn.getresponse()
        except Exception as e:  # noqa: BLE001
            msg = f'{{"error":"upstream unavailable","detail":{str(e)!r}}}'.encode()
            self.send_response(502)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(msg)))
            self.end_headers()
            if method != "HEAD":
                self.wfile.write(msg)
            return
        self.send_response(resp.status, resp.reason)
        for k, v in resp.getheaders():
            if k.lower() in ("transfer-encoding", "connection"):
                continue
            self.send_header(k, v)
        self.end_headers()
        if method != "HEAD":
            while True:
                chunk = resp.read(8192)
                if not chunk:
                    break
                self.wfile.write(chunk)
                self.wfile.flush()
        conn.close()

    def do_GET(self):
        # Socket.IO polling arrives here; plain proxy handles it.
        # WebSocket upgrades need a raw tunnel (handled in handle()).
        if (self.headers.get("Upgrade") or "").lower() == "websocket":
            self._ws_tunnel()
            return
        self._proxy("GET")

    def _ws_tunnel(self):
        target = current_target()
        if target is None:
            self.send_response(502)
            self.end_headers()
            return
        import ssl as sslmod

        raw = sslmod.create_default_context().wrap_socket(
            socket.create_connection((target.hostname, 443), timeout=30),
            server_hostname=target.hostname,
        )
        req = f"{self.command} {self.path} HTTP/1.1\r\n"
        for k, v in self.headers.items():
            if k.lower() == "host":
                v = target.hostname
            req += f"{k}: {v}\r\n"
        req += "\r\n"
        raw.sendall(req.encode())

        def pump(src, dst):
            try:
                while True:
                    data = src.recv(16384)
                    if not data:
                        break
                    dst.sendall(data)
            except OSError:
                pass
            finally:
                try:
                    dst.shutdown(socket.SHUT_WR)
                except OSError:
                    pass

        client_sock = self.connection
        t = threading.Thread(target=pump, args=(client_sock, raw), daemon=True)
        t.start()
        pump(raw, client_sock)
        t.join(timeout=5)

    def do_POST(self):
        self._proxy("POST")

    def do_PUT(self):
        self._proxy("PUT")

    def do_PATCH(self):
        self._proxy("PATCH")

    def do_DELETE(self):
        self._proxy("DELETE")

    def do_OPTIONS(self):
        self._proxy("OPTIONS")

    def do_HEAD(self):
        self._proxy("HEAD")


if __name__ == "__main__":
    with open(STATE_FILE, "w") as f:
        f.write(os.environ.get("INITIAL_TUNNEL_URL", "").strip())
    server = ThreadingHTTPServer(("127.0.0.1", PORT), Handler)
    print(f"redirector listening on 127.0.0.1:{PORT}", flush=True)
    server.serve_forever()

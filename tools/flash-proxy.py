#!/usr/bin/env python3
"""A small front door for ACE Music v1 Flash, so Randomash (on GitHub Pages) can use Flash on your pod.

Flash's own service listens only on the pod itself (127.0.0.1:23765), has no key, and refuses requests
from other websites. This proxy:

  * listens on a port RunPod exposes (default 8002, as https://<pod-id>-8002.proxy.runpod.net),
  * requires `Authorization: Bearer <FLASH_PROXY_KEY>` on every request (compared in constant time),
  * lets only Randomash's site and localhost pages call it from a browser (CORS); other sites get 403,
  * forwards only what Randomash needs (start a song, follow it, fetch its audio, stop it, service info),
  * passes only known song fields, one song per request, and never forwards Origin, cookies or the key,
  * presents every request to Flash as a local one (loopback Host), which Flash's docs allow for proxies.

Standard library only (Python 3.8+). Run it on the pod next to Flash:

    FLASH_PROXY_KEY="$(cat /workspace/.flash_proxy_key)" python3 flash-proxy.py

Settings (environment variables):
    FLASH_PROXY_KEY        required; the key Randomash sends (use a long random one, see docs/flash-pod-setup.md)
    FLASH_PROXY_PORT       port to listen on (default 8002)
    FLASH_UPSTREAM         Flash's address on the pod (default http://127.0.0.1:23765)
    FLASH_ALLOWED_ORIGINS  comma-separated browser origins (default https://gp-songtools.github.io);
                           http(s)://localhost and http(s)://127.0.0.1 on any port are always allowed
"""
import hmac
import http.client
import json
import os
import re
import sys
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlsplit, parse_qs, urlencode

KEY = os.environ.get("FLASH_PROXY_KEY", "").strip()
PORT = int(os.environ.get("FLASH_PROXY_PORT", "8002"))
UPSTREAM = urlsplit(os.environ.get("FLASH_UPSTREAM", "http://127.0.0.1:23765"))
ALLOWED = {o.strip().rstrip("/") for o in os.environ.get("FLASH_ALLOWED_ORIGINS", "https://gp-songtools.github.io").split(",") if o.strip()}
LOCAL_ORIGIN = re.compile(r"^https?://(localhost|127\.0\.0\.1)(:\d{1,5})?$")
MAX_BODY = 64 * 1024                                   # Flash's own limit for a JSON request
SID = r"[0-9a-f]{8,64}"

# (method, path pattern) -> allowed. Everything else is 404 (shutdown, settings, model loading...).
ROUTES = [
    ("GET", re.compile(r"^/api/info$")),
    ("POST", re.compile(r"^/api/sessions$")),
    ("GET", re.compile(rf"^/api/sessions/{SID}$")),
    ("GET", re.compile(rf"^/api/sessions/{SID}/events$")),
    ("GET", re.compile(rf"^/api/sessions/{SID}/(mp3|wav|flac)$")),
    ("POST", re.compile(rf"^/api/sessions/{SID}/stop$")),
]
# Song fields passed to Flash; anything else (batch, concurrency, workspace, uploads...) is dropped.
SONG_FIELDS = {"caption", "lyrics", "duration", "max_duration", "seed", "bpm", "keyscale", "timesignature",
               "language", "streaming", "abc"}


def route_ok(method, path):
    return any(m == method and p.match(path) for m, p in ROUTES)


def flash_state():
    """ready, warming, failed or down: whether Flash itself answers, for the keyless /healthz. Nothing else is shared."""
    conn = http.client.HTTPConnection(UPSTREAM.hostname, UPSTREAM.port or 80, timeout=4)
    try:
        conn.request("GET", "/api/info", headers={"Host": "127.0.0.1:%d" % (UPSTREAM.port or 80)})
        up = conn.getresponse()
        info = json.loads(up.read(256 * 1024)) if up.status == 200 else None
        state = info.get("readiness") if isinstance(info, dict) else None
        return state if state in ("ready", "warming", "failed") else "down"
    except (OSError, ValueError, http.client.HTTPException):
        return "down"
    finally:
        conn.close()


def origin_ok(origin):
    return origin.rstrip("/") in ALLOWED or bool(LOCAL_ORIGIN.match(origin))


class Proxy(BaseHTTPRequestHandler):
    server_version = "flash-proxy/1"
    sys_version = ""

    # ---- helpers ----
    def cors(self):
        o = self.headers.get("Origin")
        if o and origin_ok(o):
            self.send_header("Access-Control-Allow-Origin", o)
            self.send_header("Vary", "Origin")
            self.send_header("Access-Control-Expose-Headers", "Content-Type, Content-Length")

    def reply(self, status, obj):
        body = json.dumps(obj).encode()
        self.send_response(status)
        self.cors()
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, fmt, *args):                    # access log without headers (the key never appears)
        sys.stderr.write("%s %s\n" % (time.strftime("%H:%M:%S"), fmt % args))

    def checked(self):
        """Origin and key checks shared by GET and POST. Returns the clean path, or None after replying."""
        o = self.headers.get("Origin")
        if o and not origin_ok(o):
            self.reply(403, {"detail": "This website may not use this Flash proxy."})
            return None
        path = urlsplit(self.path).path
        if path == "/healthz" and self.command == "GET":  # no key needed: is the proxy up, and is Flash ready?
            self.reply(200, {"ok": True, "flash": flash_state()})
            return None
        auth = self.headers.get("Authorization", "")
        given = auth[7:] if auth.startswith("Bearer ") else ""
        if not given or not hmac.compare_digest(given.encode(), KEY.encode()):
            time.sleep(0.5)                               # slows down key guessing
            self.reply(401, {"detail": "Invalid key"})
            return None
        if not route_ok(self.command, path):
            self.reply(404, {"detail": "Not available through this proxy."})
            return None
        return path

    def forward(self, path, body=None):
        q = ""
        if path.endswith("/events"):                     # only since=N and progress=0|1 are passed on
            qs = parse_qs(urlsplit(self.path).query)
            keep = {}
            if qs.get("since", [""])[0].isdigit():
                keep["since"] = qs["since"][0]
            if qs.get("progress", [""])[0] in ("0", "1"):
                keep["progress"] = qs["progress"][0]
            q = ("?" + urlencode(keep)) if keep else ""
        audio = re.search(r"/(mp3|wav|flac)$", path) is not None
        conn = http.client.HTTPConnection(UPSTREAM.hostname, UPSTREAM.port or 80, timeout=600 if audio else 120)
        headers = {"Host": "127.0.0.1:%d" % (UPSTREAM.port or 80), "Accept": "*/*"}   # loopback Host, no Origin
        if body is not None:
            headers["Content-Type"] = "application/json"
        try:
            conn.request(self.command, path + q, body=body, headers=headers)
            up = conn.getresponse()
        except OSError:
            self.reply(502, {"detail": "Flash isn't running on this pod. Start it with: acemusic service start"})
            return
        self.send_response(up.status)
        self.cors()
        for h in ("Content-Type", "Content-Length", "Content-Disposition"):
            v = up.getheader(h)
            if v:
                self.send_header(h, v)
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        try:
            while True:
                chunk = up.read(64 * 1024)
                if not chunk:
                    break
                self.wfile.write(chunk)
        except (BrokenPipeError, ConnectionResetError):
            pass
        finally:
            conn.close()

    # ---- methods ----
    def do_OPTIONS(self):                                 # CORS preflight: no key needed, but origin and route must be allowed
        o = self.headers.get("Origin", "")
        method = self.headers.get("Access-Control-Request-Method", "")
        if not (o and origin_ok(o) and method in ("GET", "POST") and route_ok(method, urlsplit(self.path).path)):
            self.send_response(403)
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        self.send_response(204)
        self.cors()
        self.send_header("Access-Control-Allow-Methods", "GET, POST")
        self.send_header("Access-Control-Allow-Headers", "Authorization, Content-Type")
        self.send_header("Access-Control-Max-Age", "600")
        self.send_header("Content-Length", "0")
        self.end_headers()

    def do_GET(self):
        path = self.checked()
        if path:
            self.forward(path)

    def do_POST(self):
        path = self.checked()
        if not path:
            return
        try:
            n = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            n = -1
        if n < 0 or n > MAX_BODY:
            self.reply(413, {"detail": "Request too large."})
            return
        raw = self.rfile.read(n) if n else b""
        if path == "/api/sessions":
            try:
                req = json.loads(raw or b"{}")
            except ValueError:
                self.reply(400, {"detail": "The request is not valid JSON."})
                return
            if not isinstance(req, dict):
                self.reply(400, {"detail": "The request must be a JSON object."})
                return
            raw = json.dumps({k: v for k, v in req.items() if k in SONG_FIELDS}).encode()
        else:
            raw = b"{}"                                   # stop takes no fields
        self.forward(path, raw)


def main():
    if len(KEY) < 16:
        sys.exit("Set FLASH_PROXY_KEY to a long random key (16+ characters). See docs/flash-pod-setup.md.")
    srv = ThreadingHTTPServer(("0.0.0.0", PORT), Proxy)
    srv.daemon_threads = True
    sys.stderr.write("flash-proxy on port %d -> %s; browser origins: %s (+ localhost)\n"
                     % (PORT, UPSTREAM.geturl(), ", ".join(sorted(ALLOWED)) or "none"))
    srv.serve_forever()


if __name__ == "__main__":
    main()

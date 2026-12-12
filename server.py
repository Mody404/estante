"""Estante: lector de la biblioteca Audiobookshelf para el móvil y el iPad.

Uso: python server.py
En el iPhone o iPad, abre la dirección que imprime y elige Añadir a pantalla de inicio.
"""

import base64
import json
import os
import socket
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

ROOT = os.path.dirname(os.path.abspath(__file__))
STATIC = os.path.join(ROOT, "static")
HOST = "0.0.0.0"
PORT = 8787
DEFAULT_SERVER = "http://192.168.1.123:13378"
COOKIE = "estante"
FILES = {
    "/": ("index.html", "text/html; charset=utf-8"),
    "/app.js": ("app.js", "text/javascript; charset=utf-8"),
    "/app.css": ("app.css", "text/css; charset=utf-8"),
    "/epub.min.js": ("epub.min.js", "text/javascript; charset=utf-8"),
    "/jszip.min.js": ("jszip.min.js", "text/javascript; charset=utf-8"),
    "/manifest.webmanifest": ("manifest.webmanifest", "application/manifest+json"),
    "/icon.png": ("icon.png", "image/png"),
}


def lan_ip():
    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        sock.connect(("192.168.1.123", 13378))
        return sock.getsockname()[0]
    except OSError:
        return "127.0.0.1"
    finally:
        sock.close()


def encode_session(data):
    raw = json.dumps(data, separators=(",", ":")).encode("utf-8")
    return base64.urlsafe_b64encode(raw).decode("ascii")


def decode_session(value):
    try:
        padded = value + "=" * (-len(value) % 4)
        data = json.loads(base64.urlsafe_b64decode(padded.encode("ascii")))
    except (ValueError, json.JSONDecodeError):
        return None
    if not isinstance(data, dict):
        return None
    token = data.get("token")
    server = data.get("server")
    if not token or not valid_server(server):
        return None
    return data


def valid_server(url):
    if not isinstance(url, str):
        return False
    cleaned = url.strip().rstrip("/")
    return cleaned.startswith("http://") or cleaned.startswith("https://")


def read_cookies(header):
    found = {}
    if not header:
        return found
    for part in header.split(";"):
        if "=" not in part:
            continue
        name, value = part.split("=", 1)
        found[name.strip()] = value.strip()
    return found


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.0"

    def log_message(self, fmt, *args):
        print("[%s] %s" % (self.log_date_time_string(), fmt % args), flush=True)

    def session(self):
        cookies = read_cookies(self.headers.get("Cookie"))
        return decode_session(cookies.get(COOKIE, ""))

    def send_json(self, status, payload, extra_headers=None):
        body = json.dumps(payload).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        for key, value in (extra_headers or []):
            self.send_header(key, value)
        self.end_headers()
        self.wfile.write(body)

    def send_file(self, name, content_type):
        path = os.path.join(STATIC, name)
        if not os.path.isfile(path):
            self.send_error(404)
            return
        with open(path, "rb") as handle:
            body = handle.read()
        self.send_response(200)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-cache")
        self.end_headers()
        self.wfile.write(body)

    def read_json(self):
        length = int(self.headers.get("Content-Length", "0") or 0)
        if length <= 0 or length > 20000:
            return None
        raw = self.rfile.read(length)
        try:
            data = json.loads(raw.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError):
            return None
        return data if isinstance(data, dict) else None

    def do_POST(self):
        path = self.path.split("?", 1)[0]
        if path != "/auth/login":
            self.send_json(404, {"error": "No existe"})
            return
        payload = self.read_json()
        if not payload:
            self.send_json(400, {"error": "Datos incompletos"})
            return
        username = str(payload.get("username") or "").strip()
        password = str(payload.get("password") or "")
        server = str(payload.get("server") or DEFAULT_SERVER).strip().rstrip("/")
        if not username or not password or not valid_server(server):
            self.send_json(400, {"error": "Falta el usuario, la contraseña o el servidor"})
            return
        body = json.dumps({"username": username, "password": password}).encode("utf-8")
        request = urllib.request.Request(
            server + "/login",
            data=body,
            headers={"Content-Type": "application/json", "Accept": "application/json"},
            method="POST",
        )
        try:
            with urllib.request.urlopen(request, timeout=20) as response:
                parsed = json.loads(response.read().decode("utf-8"))
        except urllib.error.HTTPError as error:
            detail = error.read().decode("utf-8", "replace")
            message = "Usuario o contraseña incorrectos"
            try:
                message = json.loads(detail).get("error") or message
            except json.JSONDecodeError:
                pass
            self.send_json(error.code, {"error": message})
            return
        except (urllib.error.URLError, TimeoutError, json.JSONDecodeError, OSError):
            self.send_json(502, {"error": "No llego al servidor de la biblioteca"})
            return
        user = parsed.get("user") or {}
        token = user.get("token")
        if not token:
            self.send_json(502, {"error": "El servidor no devolvió una sesión"})
            return
        session = encode_session({
            "token": token,
            "server": server,
            "username": user.get("username") or username,
        })
        cookie = "%s=%s; HttpOnly; Path=/; SameSite=Lax; Max-Age=2592000" % (COOKIE, session)
        self.send_json(200, {
            "username": user.get("username") or username,
            "server": server,
        }, [("Set-Cookie", cookie)])

    def do_GET(self):
        path = self.path.split("?", 1)[0]
        if path in FILES:
            self.send_file(*FILES[path])
            return
        if path == "/auth/session":
            current = self.session()
            if not current:
                self.send_json(401, {"error": "Sin sesión"})
                return
            self.send_json(200, {
                "username": current.get("username") or "",
                "server": current["server"],
            })
            return
        if path == "/auth/logout":
            cookie = "%s=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0" % COOKIE
            self.send_json(200, {"ok": True}, [("Set-Cookie", cookie)])
            return
        if path.startswith("/abs/"):
            self.proxy()
            return
        self.send_error(404)

    def proxy(self):
        current = self.session()
        if not current:
            self.send_json(401, {"error": "Sin sesión"})
            return
        rest = self.path[4:]
        if not rest.startswith("/api/"):
            self.send_json(403, {"error": "Ruta no permitida"})
            return
        target = current["server"] + rest
        request = urllib.request.Request(
            target,
            headers={
                "Authorization": "Bearer " + current["token"],
                "Accept": self.headers.get("Accept", "*/*"),
            },
            method="GET",
        )
        timeout = 180 if "/ebook" in rest else 40
        try:
            response = urllib.request.urlopen(request, timeout=timeout)
        except urllib.error.HTTPError as error:
            detail = error.read()
            self.send_response(error.code)
            content_type = error.headers.get("Content-Type", "application/json")
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(detail)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(detail)
            return
        except (urllib.error.URLError, TimeoutError, OSError):
            self.send_json(502, {"error": "No llego al servidor de la biblioteca"})
            return
        try:
            self.send_response(response.status)
            content_type = response.headers.get("Content-Type", "application/octet-stream")
            self.send_header("Content-Type", content_type)
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            while True:
                chunk = response.read(65536)
                if not chunk:
                    break
                self.wfile.write(chunk)
        except (BrokenPipeError, ConnectionResetError, OSError):
            pass
        finally:
            response.close()

    def do_PATCH(self):
        current = self.session()
        if not current or not self.path.startswith("/abs/"):
            self.send_json(401, {"error": "Sin sesión"})
            return
        rest = self.path[4:]
        if not rest.startswith("/api/"):
            self.send_json(403, {"error": "Ruta no permitida"})
            return
        length = int(self.headers.get("Content-Length", "0") or 0)
        if length < 0 or length > 100000:
            self.send_json(400, {"error": "Petición demasiado grande"})
            return
        body = self.rfile.read(length) if length else b""
        request = urllib.request.Request(
            current["server"] + rest,
            data=body,
            headers={
                "Authorization": "Bearer " + current["token"],
                "Content-Type": self.headers.get("Content-Type", "application/json"),
                "Accept": "application/json",
            },
            method="PATCH",
        )
        try:
            with urllib.request.urlopen(request, timeout=30) as response:
                payload = response.read()
                status = response.status
                content_type = response.headers.get("Content-Type", "application/json")
        except urllib.error.HTTPError as error:
            payload = error.read()
            status = error.code
            content_type = error.headers.get("Content-Type", "application/json")
        except (urllib.error.URLError, TimeoutError, OSError):
            self.send_json(502, {"error": "No llego al servidor de la biblioteca"})
            return
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(payload)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(payload)


def main():
    os.chdir(ROOT)
    server = ThreadingHTTPServer((HOST, PORT), Handler)
    ip = lan_ip()
    print("Estante listo", flush=True)
    print("En este PC:      http://127.0.0.1:%s" % PORT, flush=True)
    print("En el iPad/iPhone: http://%s:%s" % (ip, PORT), flush=True)
    print("Biblioteca:      %s" % DEFAULT_SERVER, flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nCerrado", flush=True)
    finally:
        server.server_close()


if __name__ == "__main__":
    main()

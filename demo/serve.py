#!/usr/bin/env python3
"""Lokale Vorschau der Statusseite mit Beispieldaten.

    python3 demo/serve.py        ->  http://127.0.0.1:8000/status/home

Liefert dieselben Pfade wie der echte nginx (`feed/nginx-status.conf`). Die Beispieldaten
in `demo/` sind ein echter Mitschnitt; alle Zeitstempel werden beim Ausliefern auf
„jetzt“ verschoben, damit die Seite die Messungen als frisch anzeigt.
Nur Standardbibliothek.
"""
import json, os, re, sys
from datetime import datetime, timezone
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

ROOT = os.path.dirname(os.path.abspath(__file__))
WEB = os.path.join(os.path.dirname(ROOT), "web")
DATA = {"status.json", "wyse-health.json", "pi-health.json"}
STAMP = re.compile(r'"(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?)(Z|[+-]\d\d:\d\d)"')


def parse(stamp, zone):
    return datetime.fromisoformat(stamp + ("+00:00" if zone == "Z" else zone))


def newest(text):
    return max(parse(*m.groups()) for m in STAMP.finditer(text))


def shifted(name):
    """Datei mit allen Zeitstempeln so verschoben, dass der neueste Punkt „jetzt“ ist."""
    with open(os.path.join(ROOT, "status.json"), encoding="utf-8") as fh:
        offset = datetime.now(timezone.utc) - newest(fh.read())
    with open(os.path.join(ROOT, name), encoding="utf-8") as fh:
        text = fh.read()

    def move(m):
        t = (parse(*m.groups()) + offset).astimezone(timezone.utc)
        return '"' + t.strftime("%Y-%m-%dT%H:%M:%S.") + f"{t.microsecond // 1000:03d}Z" + '"'

    data = json.loads(STAMP.sub(move, text))
    return json.dumps(data, ensure_ascii=False).encode()


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=WEB, **kwargs)

    def do_GET(self):
        path = self.path.split("?", 1)[0]
        if path in ("/", "/status/home/"):
            self.send_response(302)
            self.send_header("Location", "/status/home")
            self.end_headers()
            return
        if path == "/status/home":
            self.path = "/index.html"
            return super().do_GET()
        if path.startswith("/_status-ui/"):
            name = path[len("/_status-ui/"):]
            if name in DATA:
                body = shifted(name)
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Cache-Control", "no-store")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)
                return
            self.path = "/" + name
            return super().do_GET()
        self.send_error(404)


if __name__ == "__main__":
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8000
    print(f"Vorschau: http://127.0.0.1:{port}/status/home")
    ThreadingHTTPServer(("127.0.0.1", port), Handler).serve_forever()

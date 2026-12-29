"""Stands in for the server beside the phone: passes everything on to ntfy and writes down the headers the
app sends, and serves a page that says which address it was opened with."""

import http.server
import json
import re
import socket
import sys
import threading

OUT = sys.argv[1]
APP, NTFY, PAGE = 2586, 2587, 8099
LOCK = threading.Lock()


def note(name, line):
    with LOCK, open(f"{OUT}/{name}", "a") as file:
        file.write(line + "\n")


def pipe(a, b):
    try:
        while data := a.recv(65536):
            b.sendall(data)
    except OSError:
        pass
    for end in (a, b):
        try:
            end.shutdown(socket.SHUT_RDWR)
        except OSError:
            pass


HEAD = re.compile(rb"(?:GET|HEAD|POST|PUT|DELETE|OPTIONS) \S+ HTTP/1\.1\r\n.*?\r\n\r\n", re.S)


def serve(client):
    server = socket.create_connection(("127.0.0.1", NTFY))
    threading.Thread(target=pipe, args=(server, client), daemon=True).start()
    waiting, open_end = b"", False
    try:
        while data := client.recv(65536):
            if not open_end:
                waiting += data
                while found := HEAD.search(waiting):
                    head = found.group().decode("latin-1").strip()
                    waiting = waiting[found.end() :]
                    note("headers.txt", head + "\n")
                    open_end = open_end or "upgrade: websocket" in head.lower()
            server.sendall(data)
    except OSError:
        pass
    server.close()


def proxy():
    listener = socket.create_server(("0.0.0.0", APP), backlog=50)
    while True:
        threading.Thread(target=serve, args=(listener.accept()[0],), daemon=True).start()


SETUP = """<!doctype html><meta name=viewport content="width=device-width"><title>Setup</title>
<style>a{position:fixed;inset:0;display:grid;place-items:center;font:28px sans-serif}</style>
<a href="ntfy://10.0.2.2:2586/alerts?secure=false">Subscribe in the app</a>"""
# One page that says where it is: when it loads, and when only the part after # changes.
WHERE = """<!doctype html><meta name=viewport content="width=device-width"><title>Made-up console</title>
<body style="font:24px sans-serif;overflow-wrap:anywhere"><script>
const page=Math.random().toString(36).slice(2,8)
const say=(why)=>{document.body.textContent=location.href
fetch('/seen',{method:'POST',body:JSON.stringify({why,page,href:location.href})})}
addEventListener('hashchange',()=>say('changed'));say('loaded')</script>"""


class Page(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        body = (SETUP if self.path == "/setup" else WHERE).encode()
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self):
        said = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        note("seen.txt", f"{said['why']} {said['page']} {said['href']}")
        self.send_response(204)
        self.end_headers()

    def log_message(self, *_):
        pass


threading.Thread(target=proxy, daemon=True).start()
http.server.ThreadingHTTPServer(("0.0.0.0", PAGE), Page).serve_forever()

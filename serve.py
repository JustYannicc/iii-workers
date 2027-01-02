import http.server as h, socket, sys, threading
class Q(h.BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path.startswith("/from-"): open("/tmp/asked.txt", "a").write(self.path + "\n")   # who got through
        self.send_response(200); self.end_headers(); self.wfile.write(b"this Mac")
    def log_message(self, *a): pass
class V6(h.ThreadingHTTPServer): address_family = socket.AF_INET6
def udp(at, family):
    s = socket.socket(family, socket.SOCK_DGRAM); s.bind((at, 41003))
    while True: _, who = s.recvfrom(64); s.sendto(b"this Mac", who)
if len(sys.argv) > 1: h.ThreadingHTTPServer(("127.0.0.1", 41711), Q).serve_forever()   # the user's own service
for at in "127.0.0.1 100.64.7.7 192.168.77.7 10.77.7.7".split(): threading.Thread(target=udp, args=(at, socket.AF_INET)).start()
for at in "::1 fd7a:115c:a1e0::7".split(): threading.Thread(target=udp, args=(at, socket.AF_INET6)).start()
threading.Thread(target=V6(("::", 41002), Q).serve_forever).start()
h.ThreadingHTTPServer(("0.0.0.0", 41001), Q).serve_forever()

import http.server as h, socket, subprocess, sys, threading, time
class Q(h.BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path.startswith("/from-"):   # who got through, and which program of whom
            at = time.time(); open("/tmp/asked.txt", "a").write(self.path + "\n")
            who = subprocess.run(["sudo", "lsof", "-nP", "-iTCP:%d" % self.client_address[1]], capture_output=True, text=True).stdout.splitlines()[1:]
            print("   asked:", self.path, "at %.1f" % at, "by", sorted({" ".join(l.split()[:3:2]) for l in who if ":%d->" % self.client_address[1] in l}), flush=True)
        self.send_response(200); self.end_headers(); self.wfile.write(b"this Mac")
    do_HEAD = do_OPTIONS = do_PROPFIND = do_POST = do_GET
    def log_message(self, *a): pass
class V6(h.ThreadingHTTPServer): address_family = socket.AF_INET6
def udp(at, family):
    s = socket.socket(family, socket.SOCK_DGRAM); s.bind((at, 41003))
    while True: _, who = s.recvfrom(64); s.sendto(b"this Mac", who)
if sys.argv[1:] == ["root"]: h.ThreadingHTTPServer(("0.0.0.0", 41003), Q).serve_forever()   # a service of root's, asked from a private address
if len(sys.argv) > 1: h.ThreadingHTTPServer(("127.0.0.1", 41711), Q).serve_forever()   # the user's own service
def plain(port):   # only notes that somebody connected: for what the kernel opens when a folder is mounted
    s = socket.create_server(("0.0.0.0", port))
    while True: c, _ = s.accept(); open("/tmp/asked.txt", "a").write("/from-port-%d\n" % port); print("   asked: port", port, flush=True); c.close()
for port in (41445, 41049): threading.Thread(target=plain, args=(port,)).start()
for at in "127.0.0.1 100.64.7.7 192.168.77.7 10.77.7.7".split(): threading.Thread(target=udp, args=(at, socket.AF_INET)).start()
for at in "::1 fd7a:115c:a1e0::7".split(): threading.Thread(target=udp, args=(at, socket.AF_INET6)).start()
threading.Thread(target=V6(("::", 41002), Q).serve_forever).start()
h.ThreadingHTTPServer(("0.0.0.0", 41001), Q).serve_forever()

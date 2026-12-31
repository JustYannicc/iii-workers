"""Can the released app be used as it is: words put in from outside, and its text sent through a step that asks a server?"""
import hashlib, http.server, json, os, pathlib, subprocess, threading, time, urllib.error, urllib.request
HEX, home = os.environ["HEX"], pathlib.Path.home()
seen = []
class Clean(http.server.BaseHTTPRequestHandler):
    def do_POST(self):
        b = json.loads(self.rfile.read(int(self.headers["Content-Length"]))); seen.append(b)
        if down.is_set(): time.sleep(5)
        out = json.dumps({"text": b["text"].replace("um ", "").capitalize() + "."}).encode()
        try: self.send_response(200); self.send_header("Content-Length", str(len(out))); self.end_headers(); self.wfile.write(out)
        except BrokenPipeError: pass
    def log_message(self, *a): pass
down = threading.Event(); srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Clean); threading.Thread(target=srv.serve_forever, daemon=True).start()
def hex_(*a): r = subprocess.run([HEX, *a], capture_output=True, text=True, timeout=60); return r.returncode, (r.stdout + r.stderr).strip()
print("init", hex_("commands", "init")); conf = home / ".config/hex/hex.config.ts"
src = """import { defineHexConfig } from "@hex/commands"
export default defineHexConfig({ transformations: { "clean": { name: "Clean", timeout: 2000,
  transform: async (text, context) => {
    const r = await fetch("http://127.0.0.1:%d/clean", { method: "POST", body: JSON.stringify({ text, context }) })
    return (await r.json()).text } } } })
""" % srv.server_port
conf.write_text(src); print("check", hex_("commands", "check"))
share = home / ".local/share/hex"; share.mkdir(parents=True, exist_ok=True)
for lab in ("api-processing", "parakeet-ultra"): print(lab, hex_("labs", "on", lab))
f = share / "settings.json"; s = json.loads(f.read_text()); s["dictation_processing"]["default_mode"]["transformations"] = ["clean"]; f.write_text(json.dumps(s))
print("model", hex_("model", "install", "parakeet_unified_en")[1][-160:] if False else "not needed")
app = None
for name in ("hex.config.ts", str(conf)):
    (share / "transform-trust.json").write_text(json.dumps({"approved": hashlib.sha256(name.encode() + b"\0" + src.encode() + b"\0").hexdigest()}))
    app = subprocess.Popen([HEX, "service"], stdout=open("app.log", "a"), stderr=subprocess.STDOUT)
    for _ in range(60):
        time.sleep(1)
        if hex_("status")[0] == 0: break
    print("status", hex_("status")[1][:500])
    d = json.loads((share / "local-api.json").read_text())
    def process(text):
        q = urllib.request.Request(f"http://127.0.0.1:{d['port']}/processing?process=global", data=json.dumps({"text": text}).encode(),
            headers={"Authorization": "Bearer " + d["token"], "Content-Type": "application/json"})
        t = time.perf_counter()
        try: r = json.loads(urllib.request.urlopen(q, timeout=60).read())
        except urllib.error.HTTPError as e: r = {"error": e.code, "body": e.read().decode()[:300]}
        return round(1000 * (time.perf_counter() - t)), r
    print("words", hex_("vocabulary", "add", "Signalbox", "--sounds-like", "signal box,single box"), hex_("vocabulary", "list", "--json"))
    print("through the step:", process("um send it to the single box team")); print("server saw:", seen[-1:])
    if seen:
        print("ten more, ms:", sorted(process("um send it again number %d" % i)[0] for i in range(10)))
        down.set(); print("server hangs:", process("um send it to the team")); down.clear()
        srv.shutdown(); srv.server_close(); print("server gone:", process("um send it to the team"))
        print("removed", hex_("vocabulary", "remove", "Signalbox")); hex_("quit"); break
    hex_("quit"); app.wait(20)
print(open("app.log").read()[-1500:])

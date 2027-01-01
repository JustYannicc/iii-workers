"""Is anything said ever lost? Can another program run the released app with its indicator hidden: start, words and loudness while speaking, text at the end, paste, learning?"""
import json, os, pathlib, subprocess, threading, time, urllib.error, urllib.request
import time_speech as ts
HEX = os.environ["HEX"]; SUP = pathlib.Path.home() / "Library/Application Support/hex"
def run(*a, t=90): r = subprocess.run(a, capture_output=True, text=True, timeout=t); return r.returncode, (r.stdout + r.stderr).strip()
def hex_(*a, t=90): return run(HEX, *a, t=t)
BOX = pathlib.Path(os.environ["RUNNER_TEMP"]) / "target"
def box(): return json.loads((BOX / "state.json").read_text())
def order(o): (BOX / "order.tmp").write_text(o); (BOX / "order.tmp").rename(BOX / "order.txt"); time.sleep(1)
def show(*a): print(*a, flush=True)
SUP.mkdir(parents=True, exist_ok=True); (SUP / "onboarding-complete").write_text("")
english = [c for c in ts.clips() if c[0] == "en"]
for i, c in enumerate(english[:4]): open(f"c{i}.wav", "wb").write(c[1]); show("clip", i, round(c[2], 1), "s", c[3][:120])
subprocess.run(["open", "-a", "Hex", "--args", "app", "--hidden"]); time.sleep(8)
show(hex_("model", "install", "parakeet_unified_en", t=600)[1][-120:])
for k, v in (("indicator_position", "hidden"), ("sound_effects", "off")): show(k, hex_("settings", "set", k, v))
for _ in range(60):
    code, out = hex_("status", "--json"); time.sleep(2)
    if code == 0 and json.loads(out)["capture"]["state"] == "idle" and json.loads(out)["permissions"]["ready"] and not json.loads(out)["model"]["preparing"]: break
s = json.loads(out); show({k: s.get(k) for k in ("listener", "capture", "permissions", "model")})
d = json.loads((SUP / "local-api.json").read_text()); BASE = f"http://127.0.0.1:{d['port']}"
def call(path, body=None, owner=None, method="POST", stream=False):
    h = {"Authorization": "Bearer " + d["token"]}
    if owner: h["X-Hex-Dictation-Token"] = owner
    if body is not None: h["Content-Type"] = "application/json"
    q = urllib.request.Request(BASE + path, data=None if method == "GET" else json.dumps(body).encode() if body is not None else b"", headers=h, method=method)
    try: r = urllib.request.urlopen(q, timeout=120); return r if stream else json.loads(r.read() or b"{}")
    except urllib.error.HTTPError as e: return {"error": e.code, "body": e.read().decode()[:300]}

import hashlib, http.server, socket, wave
import numpy as np
seen = []
class Clean(http.server.BaseHTTPRequestHandler):
    def do_POST(self):
        b = self.rfile.read(int(self.headers["Content-Length"])).decode(); seen.append(b); out = ("CLEAN " + b).encode()
        self.send_response(200); self.send_header("Content-Length", str(len(out))); self.end_headers(); self.wfile.write(out)
    def log_message(self, *a): pass
srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Clean); threading.Thread(target=srv.serve_forever, daemon=True).start()
def start_app():
    global d, BASE
    subprocess.run(["open", "-a", "Hex", "--args", "app", "--hidden"])
    for _ in range(60):
        time.sleep(1); c, o = hex_("status", "--json")
        if c == 0 and json.loads(o)["capture"]["state"] == "idle" and json.loads(o)["permissions"]["ready"]: break
    time.sleep(3); d = json.loads((SUP / "local-api.json").read_text()); BASE = f"http://127.0.0.1:{d['port']}"
show(hex_("vocabulary", "add", "Kwiltor", "--sounds-like", "quilter"), hex_("labs", "on", "api-processing"), hex_("settings", "set", "history_retention", "off")); hex_("commands", "init"); hex_("quit", "--force"); time.sleep(4)
src = """import { defineHexConfig } from "@hex/commands"
export default defineHexConfig({ transformations: { "clean": { name: "Clean", timeout: 5000,
  transform: async (text) => (await fetch("http://127.0.0.1:%d/", { method: "POST", body: text })).text() } } })
""" % srv.server_port
(pathlib.Path.home() / ".config/hex/hex.config.ts").write_text(src)
(SUP / "transform-trust.json").write_text(json.dumps({"approved": hashlib.sha256(b"hex.config.ts\0" + src.encode() + b"\0").hexdigest()}))
f = SUP / "settings.json"; s = json.loads(f.read_text()); s["dictation_processing"]["default_mode"]["transformations"] = ["clean"]; f.write_text(json.dumps(s)); start_app()
def tap(r, pcm):
    try:
        x = call(f"/dictations/{r['id']}/audio", owner=r["ownerToken"], method="GET", stream=True)
        if isinstance(x, dict): show("  no sound:", x); return
        while b := x.read1(65536): pcm.append(b)
    except Exception as e: show("  sound ended:", type(e).__name__)
def save(pcm, rate, name):
    raw = b"".join(pcm); a = np.frombuffer(raw[:len(raw) // 4 * 4], "<f4"); w = wave.open(name, "wb"); w.setnchannels(1); w.setsampwidth(2); w.setframerate(rate)
    w.writeframes((np.clip(a, -1, 1) * 32767).astype("<i2").tobytes()); w.close(); return round(len(a) / rate, 2)
def begin():
    r = call("/dictations", {"source": "keep-try"}); pcm, stop = [], threading.Event(); threading.Thread(target=tap, args=(r, pcm), daemon=True).start()
    def beat():
        while not stop.wait(3): call(f"/dictations/{r['id']}/heartbeat", owner=r["ownerToken"])
    threading.Thread(target=beat, daemon=True).start(); return r, pcm, stop
def hear(name):
    q = urllib.request.Request(BASE + "/transcriptions?model=parakeet_unified_en&language=en", data=open(name, "rb").read(), headers={"Authorization": "Bearer " + d["token"], "Content-Type": "audio/wav"})
    try: return json.loads(urllib.request.urlopen(q, timeout=300).read())["transcript"]
    except urllib.error.HTTPError as e: return f"{e.code} {e.read()[:200]}"
show("\n1. The program keeps the sound itself while Hex records")
for i in (0, 2):
    r, pcm, stop = begin(); subprocess.run(["afplay", f"c{i}.wav"]); t = call(f"/dictations/{r['id']}/finish", owner=r["ownerToken"]); stop.set(); time.sleep(1)
    show("Hex heard:", t); show("  kept seconds:", save(pcm, r["sampleRate"], f"k{i}.wav")); show("  the kept sound, heard again:", hear(f"k{i}.wav"))
show("  words and clean-up for a text:", call("/processing?process=global", {"text": t.get("transcript", "")}))
show("\n2. A dictation by command, with the clean-up step, handed over; the next one starts at once")
subprocess.run(["open", "Target.app", "--args", str(BOX)]); time.sleep(5); order("clear"); hex_("dictation", "start"); subprocess.run(["afplay", "c0.wav"]); got = []
th = threading.Thread(target=lambda: got.append(hex_("dictation", "stop", "--print"))); th.start(); time.sleep(.5); show("next start:", hex_("dictation", "start")); subprocess.run(["afplay", "c1.wav"]); th.join(90); show("first:", got); show("second:", hex_("dictation", "stop", "--print")); show("window:", box()["text"] == "", "server saw:", len(seen))
show("\n3. Hex dies while it records")
r, pcm, stop = begin(); subprocess.run(["afplay", "c1.wav"]); subprocess.run(["pkill", "-9", "-f", "Hex.app/Contents/MacOS/hex"]); stop.set(); time.sleep(2); show("  kept seconds:", save(pcm, r["sampleRate"], "dead.wav"))
start_app(); show("  heard after the restart:", hear("dead.wav")); show("in Hex's own folders:", sorted(x.name for x in SUP.iterdir())); show("history:", hex_("history", "--limit", "5", "--json")[1].replace("\n", "")[:300]); show(hex_("quit", "--force"))

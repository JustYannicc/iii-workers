"""Can another program run the released app with its indicator hidden: start, words and loudness while speaking, text at the end, paste, learning?"""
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
show("can", call("/capabilities", method="GET"))
def follow(path, owner, into, t0):
    r = call(path, owner=owner, method="GET", stream=True)
    if isinstance(r, dict): into.append(r); return
    for line in r:
        if line.startswith(b"data:"): into.append((round(time.perf_counter() - t0, 2), json.loads(line[5:])))
show("\n1. A recording started by another program")
for i in range(3):
    t = time.perf_counter(); r = call("/dictations", {"source": "window-try", "partials": True})
    if "error" in r: show("start", r); break
    show("started after ms", round(1000 * (time.perf_counter() - t)), {k: v for k, v in r.items() if k != "ownerToken"}); words, loud = [], []
    for p, l in (("partials", words), ("levels", loud)): threading.Thread(target=follow, args=(f"/dictations/{r['id']}/{p}", r["ownerToken"], l, t), daemon=True).start()
    alive = threading.Event()
    def beat(id=r["id"], own=r["ownerToken"], alive=alive):
        while not alive.wait(3): call(f"/dictations/{id}/heartbeat", owner=own)
    threading.Thread(target=beat, daemon=True).start()
    if i == 1: show("shortcut's start meanwhile:", hex_("dictation", "start"))
    subprocess.run(["afplay", f"c{i}.wav"]); e = time.perf_counter(); f = call(f"/dictations/{r['id']}/finish", owner=r["ownerToken"])
    alive.set(); show("text after ms", round(1000 * (time.perf_counter() - e)), f); show("  words while speaking:", len(words), words[:1], words[-1:]); show("  loudness:", len(loud), min(x[1]["peakDb"] for x in loud) if loud else None, max(x[1]["peakDb"] for x in loud) if loud else None)
show("in its own history:", hex_("history", "--limit", "5", "--json")[1][:600])
show("\n1b. Live words the other way: we record, it only listens (/streams)")
import wave
v = call("/streams", {"sampleFormat": "s16le", "sampleRate": 16000})
if "error" in v: show(v)
else:
    show({k: x for k, x in v.items() if k != "ownerToken"}); got, t0 = [], time.perf_counter()
    H = {"Authorization": "Bearer " + d["token"], "X-Hex-Stream-Token": v["ownerToken"]}
    def events():
        for line in urllib.request.urlopen(urllib.request.Request(f"{BASE}/streams/{v['id']}/events", headers=H), timeout=120):
            if line.startswith(b"data:"): got.append((round(time.perf_counter() - t0, 2), json.loads(line[5:])))
    threading.Thread(target=events, daemon=True).start(); raw = wave.open("c2.wav").readframes(10**9)
    for k in range(0, len(raw), 6400):
        urllib.request.urlopen(urllib.request.Request(f"{BASE}/streams/{v['id']}/audio", data=raw[k:k + 6400], headers={**H, "Content-Type": "application/octet-stream"}), timeout=30).read()
        time.sleep(max(0, t0 + (k + 6400) / 32000 - time.perf_counter()))
    e = time.perf_counter(); f = json.loads(urllib.request.urlopen(urllib.request.Request(f"{BASE}/streams/{v['id']}/finish", data=b"", headers=H), timeout=130).read())
    show("text after ms", round(1000 * (time.perf_counter() - e)), f["text"]); p = [x for x in got if x[1]["type"] == "partial"]; show("partials", len(p), p[:2], p[-1:])
show("\n2. Written at the cursor, with a word of ours put right")
show("word", hex_("vocabulary", "add", "Kwiltor", "--sounds-like", "quilter"))
subprocess.run(["open", "Target.app", "--args", str(BOX)]); time.sleep(5); show(box()); order("clear")
show("start", hex_("dictation", "start")); subprocess.run(["afplay", "c0.wav"]); e = time.perf_counter(); show("stop", hex_("dictation", "stop"))
while not box()["text"] and time.perf_counter() - e < 30: time.sleep(.05)
show("in the window after ms", round(1000 * (time.perf_counter() - e)), box())
show("\n3. Learning: a name put right in the window")
for name in ("Zembrauk", "Zembrauk"):
    w = box()["text"].split()
    if not w: break
    time.sleep(1); order(f"replace|{w[-1].strip('.,')}|{name}"); time.sleep(1); show("now:", box()["text"]); order("away"); time.sleep(3); show(box()["front"], "words:", hex_("vocabulary", "list", "--json")[1].replace("\n", "")[:500])
    order("clear"); hex_("dictation", "start"); subprocess.run(["afplay", "c0.wav"]); hex_("dictation", "stop"); time.sleep(8)
show("\n4. Text taken instead of pasted"); order("clear")
show(hex_("dictation", "start")); subprocess.run(["afplay", "c1.wav"]); show("handed over:", hex_("dictation", "stop", "--print")); time.sleep(2); show("window:", box())
show("\n5. Escape while its window is hidden")
show(hex_("dictation", "start")); time.sleep(2); order("escape"); show("after Escape:", json.loads(hex_("status", "--json")[1])["capture"], box()); show(hex_("dictation", "stop")); time.sleep(3); show("window:", box()["text"])
show("history:", hex_("history", "--limit", "9", "--json")[1].replace("\n", "")[:900])
show(hex_("quit", "--force"))

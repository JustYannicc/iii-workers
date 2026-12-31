"""Can another program run the released app with its indicator hidden: start, words and loudness while speaking, text at the end, paste, learning?"""
import json, os, pathlib, subprocess, threading, time, urllib.error, urllib.request
import time_speech as ts
HEX = os.environ["HEX"]; SUP = pathlib.Path.home() / "Library/Application Support/hex"
def run(*a, t=90): r = subprocess.run(a, capture_output=True, text=True, timeout=t); return r.returncode, (r.stdout + r.stderr).strip()
def hex_(*a, t=90): return run(HEX, *a, t=t)
def osa(s): return run("osascript", "-e", s, t=30)
def show(*a): print(*a, flush=True)
SUP.mkdir(parents=True, exist_ok=True); (SUP / "onboarding-complete").write_text("")
english = [c for c in ts.clips() if c[0] == "en"]
for i, c in enumerate(english[:4]): open(f"c{i}.wav", "wb").write(c[1]); show("clip", i, round(c[2], 1), "s", c[3][:120])
subprocess.run(["open", "-a", "Hex", "--args", "app", "--hidden"]); time.sleep(8)
show(hex_("model", "install", "parakeet_unified_en", t=600)[1][-120:])
for k, v in (("indicator_position", "hidden"), ("sound_effects", "off")): show(k, hex_("settings", "set", k, v))
for _ in range(60):
    code, out = hex_("status", "--json"); time.sleep(2)
    if code == 0 and json.loads(out)["capture"]["state"] == "idle" and json.loads(out)["permissions"]["ready"]: break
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
    if i == 1: show("shortcut's start meanwhile:", hex_("dictation", "start"))
    subprocess.run(["afplay", f"c{i}.wav"]); e = time.perf_counter(); f = call(f"/dictations/{r['id']}/finish", owner=r["ownerToken"])
    show("text after ms", round(1000 * (time.perf_counter() - e)), f); show("  words while speaking:", len(words), words[:1], words[-1:]); show("  loudness:", len(loud), loud[:1])
show("in its own history:", hex_("history", "--limit", "5", "--json")[1][:600])
show("\n2. Written at the cursor, with a word of ours put right")
first = english[0][3].split(); wrong = first[1].lower(); show("word", wrong, "->", hex_("vocabulary", "add", "Kwiltor", "--sounds-like", wrong))
osa('tell application "TextEdit" to activate'); time.sleep(3); osa('tell application "TextEdit" to make new document'); time.sleep(2)
text = lambda: osa('tell application "TextEdit" to get text of document 1')[1]
show("start", hex_("dictation", "start")); subprocess.run(["afplay", "c0.wav"]); show("stop", hex_("dictation", "stop")); time.sleep(4); got = text(); show("in the document:", repr(got))
show("\n3. Learning: a name put right in the document by keys")
if got:
    w = got.split()[-1].strip(".,"); show("last word", w, "-> Zembrauk")
    show(osa('tell application "System Events" to key code 119 using command down')); show(osa('tell application "System Events" to key code 123 using {option down, shift down}')); show(osa('tell application "System Events" to keystroke "Zembrauk"')); time.sleep(2)
    show("now:", repr(text())); osa('tell application "Finder" to activate'); time.sleep(4); show("words:", hex_("vocabulary", "list", "--json")[1][:600])
show("\n4. Text taken instead of pasted"); before = text(); osa('tell application "TextEdit" to activate'); time.sleep(1)
show(hex_("dictation", "start")); subprocess.run(["afplay", "c1.wav"]); show("handed over:", hex_("dictation", "stop", "--print")); time.sleep(2); show("document unchanged:", before == text())
show("\n5. Escape while its window is hidden")
show(hex_("dictation", "start")); time.sleep(2); osa('tell application "System Events" to key code 53'); time.sleep(1)
show("after Escape:", json.loads(hex_("status", "--json")[1])["capture"], hex_("dictation", "stop")); show("document unchanged:", before == text())
subprocess.run(["screencapture", "-x", "screen.png"]); show(hex_("quit", "--force"))

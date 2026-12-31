"""The real app on a Mac: how long from stop to text, and do graphics surfaces stay behind? Counting as in ioclasscount: all minus held."""
import json, os, pathlib, re, statistics as st, subprocess, time
import time_speech as ts
HEX = os.environ["HEX"]; SUP = pathlib.Path.home() / "Library/Application Support/hex"
def hex_(*a, t=90):
    r = subprocess.run([HEX, *a], capture_output=True, text=True, timeout=t); return r.returncode, (r.stdout + r.stderr).strip()
def surfaces():
    d = dict(re.findall(r"^\s*(\S+) = (\d+)", subprocess.run(["/usr/sbin/ioclasscount"], capture_output=True, text=True).stdout, re.M))
    a, h = int(d["IOSurface"]), int(d["IOSurfaceClient"]); return a, h, a - h
SUP.mkdir(parents=True, exist_ok=True); (SUP / "onboarding-complete").write_text("")
print(hex_("labs", "on", "parakeet-ultra"), hex_("labs", "on", "live-text"))
clips = [c for c in ts.clips() if c[2] < 12][:8]
for i, c in enumerate(clips): open(f"c{i}.wav", "wb").write(c[1])
before = surfaces(); print("before the app: all %d held %d ownerless %d" % before)
subprocess.run(["open", "-a", "Hex", "--args", "app", "--hidden"]); time.sleep(8)
print(hex_("model", "install", "parakeet_ultra", t=600)[1][-200:])
for _ in range(60):
    code, out = hex_("status", "--json"); time.sleep(2)
    if code == 0 and json.loads(out).get("capture", {}).get("state") == "idle" and json.loads(out)["permissions"]["ready"]: break
print(out[:1500]); pid = json.loads(out)["pid"]
print("run  all held ownerless  memory MB"); took, texts, end = [], [], time.time() + 1200
for i in range(121):
    if i % 10 == 0:
        time.sleep(3); print("%3d %5d %5d %5d  %6.0f" % (i, *surfaces(), ts.memory(pid)[0]), flush=True)
    if time.time() > end: print("time is over"); break
    r = hex_("dictation", "start")
    if r[0]: print("start", r); break
    subprocess.run(["afplay", f"c{i % len(clips)}.wav"]); t = time.perf_counter(); r = hex_("dictation", "stop", "--print")
    took.append(1000 * (time.perf_counter() - t)); texts.append(r)
    if i < 3 or (r[0] and i < 12): print(r, flush=True)
if took: print("stop to text, ms: median %.0f longest %.0f; with text %d of %d" % (st.median(took), max(took), sum(x[0] == 0 for x in texts), len(texts)))
subprocess.run(["screencapture", "-x", "screen.png"]); print(hex_("quit", "--force")); time.sleep(15); print("after the quit: all %d held %d ownerless %d" % surfaces())

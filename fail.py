"""When the released app cannot put a dictation into the window: where is the text afterwards, and can it be had again?"""
import json, os, pathlib, subprocess, time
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
for i, c in enumerate(english[:6]): open(f"c{i}.wav", "wb").write(c[1]); show("clip", i, round(c[2], 1), "s", c[3][:120])
subprocess.run(["open", "-a", "Hex", "--args", "app", "--hidden"]); time.sleep(8)
show(hex_("model", "install", "parakeet_unified_en", t=600)[1][-120:])
for k, v in (("indicator_position", "hidden"), ("sound_effects", "off")): show(k, hex_("settings", "set", k, v))
for _ in range(60):
    code, out = hex_("status", "--json"); time.sleep(2)
    if code == 0 and json.loads(out)["capture"]["state"] == "idle" and json.loads(out)["permissions"]["ready"] and not json.loads(out)["model"]["preparing"]: break
s = json.loads(out); show({k: s.get(k) for k in ("listener", "capture", "permissions", "model")})

def entries(): return json.loads(hex_("history", "--limit", "100", "--json")[1])["entries"]
def newest(): e = max(entries(), key=lambda e: e["timestamp_ms"]); return e.get("final_text") or e.get("text") or ""
def clip(): return subprocess.run(["pbpaste"], capture_output=True).stdout.decode(errors="replace")
def old(): subprocess.run(["pbcopy"], input=b"old clipboard")
def same(text, i):
    want, got = ts.words(english[i][3]), ts.words(text); return bool(got) and ts.errors(want, got) <= len(want) / 2
def failed():
    lines = [l for l in hex_("logs", "--process", "-n", "400")[1].splitlines() if "dictation failed" in l or "left the dictation" in l]
    return lines[-1][-200:] if lines else ""
def dictate(i):
    before = len(entries()); show("  start", hex_("dictation", "start")); subprocess.run(["afplay", f"c{i}.wav"]); show("  stop", hex_("dictation", "stop")); time.sleep(9)
    return len(entries()) > before
def after(i, kept):
    show("  in the window:", same(box()["text"], i), "| in its history:", kept and same(newest(), i), "| on the clipboard:", same(clip(), i), repr(clip()[:70])); show("  its log:", failed())
def again(i):
    old(); order("mode|takes"); order("clear"); show("  paste-last:", hex_("paste-last")); time.sleep(4); show("  ... brings it back:", same(box()["text"], i), repr(box()["text"][:70]))
subprocess.run(["open", "Target.app", "--args", str(BOX)]); time.sleep(5); order("clear"); old()
show("\n0. A paste that works"); k = dictate(0); after(0, k); show("  one entry:", {a: str(b)[:60] for a, b in entries()[0].items()})
show("\n1. The window never hears the paste keys"); order("clear"); old(); order("mode|deaf"); k = dictate(1); after(1, k); again(1)
show("\n2. The window reads the text and loses it"); order("clear"); old(); order("mode|loses"); k = dictate(2); after(2, k); again(2)
show("\n3. Another program is in front, without a text field"); order("clear"); old(); order("away"); k = dictate(0); show("  front:", box()["front"]); after(0, k); again(0)
def refused(i):
    """Dictates while the clipboard keeps changing, until the app itself reports a failure."""
    for n in range(5):
        order("mode|takes"); order("clear"); order("busy"); k = dictate(i); order("calm"); time.sleep(3); show("  try", n + 1, "reported as failed:", not k); after(i, k)
        if not k: return True
    show("  never reported as failed"); return False
show("\n4. The app itself gives up, because the clipboard changes under it")
if refused(1): again(1)
show("\n5. The same, then a dictation that works")
if refused(4): old(); order("clear"); dictate(3); show("  the new one is in the window:", same(box()["text"], 3)); again(4)
show("\n6. The same, then the app is quit and opened again")
if refused(5):
    show(hex_("quit", "--force")); time.sleep(4); subprocess.run(["open", "-a", "Hex", "--args", "app", "--hidden"])
    for _ in range(60):
        time.sleep(1); c, o = hex_("status", "--json")
        if c == 0 and json.loads(o)["capture"]["state"] == "idle" and json.loads(o)["permissions"]["ready"]: break
    time.sleep(3); again(5)
show(hex_("quit", "--force"))

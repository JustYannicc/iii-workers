"""The released app types into pages of Chromium 155 and 156 instead of pasting. Which events does a page get, and how fast?"""
import glob, hashlib, http.server, json, os, pathlib, subprocess, threading, time
import time_speech as ts
HEX = os.environ["HEX"]; SUP = pathlib.Path.home() / "Library/Application Support/hex"
def run(*a, t=90): r = subprocess.run(a, capture_output=True, text=True, timeout=t); return r.returncode, (r.stdout + r.stderr).strip()
def hex_(*a, t=90): return run(HEX, *a, t=t)
def show(*a): print(*a, flush=True)
SUP.mkdir(parents=True, exist_ok=True); (SUP / "onboarding-complete").write_text("")
english = [c for c in ts.clips() if c[0] == "en"]
for i, c in enumerate([min(english, key=lambda c: c[2])]): open(f"c{i}.wav", "wb").write(c[1]); show("clip", i, round(c[2], 1), "s", c[3][:120])
subprocess.run(["open", "-a", "Hex", "--args", "app", "--hidden"]); time.sleep(8)
show(hex_("model", "install", "parakeet_unified_en", t=600)[1][-120:])
for k, v in (("indicator_position", "hidden"), ("sound_effects", "off")): show(k, hex_("settings", "set", k, v))
for _ in range(60):
    code, out = hex_("status", "--json"); time.sleep(2)
    if code == 0 and json.loads(out)["capture"]["state"] == "idle" and json.loads(out)["permissions"]["ready"] and not json.loads(out)["model"]["preparing"]: break
s = json.loads(out); show({k: s.get(k) for k in ("listener", "capture", "permissions", "model")})

TEXTS = {"one letter": "y", "two letters": "ok", "short": "Yes, do that.", "two words": "Oh no", "long": "Please look at the second page again, the numbers in the table do not add up, and the last column is missing its heading. Then tell me what you would change first, and why you would start there.",
         "umlaut and emoji": "Grüße aus Zürich, schön so 🎉 und gleich weiter mit Öl.", "two lines": "This is the first line\nand this the second"}
now = {"text": ""}; seen = []
PAGE = """<!doctype html><meta charset=utf-8><title>events</title><body>%s<script>
const box = document.querySelector("#box"), out = []; box.focus(); addEventListener("focus", () => box.focus())
if (box.isContentEditable && box.firstChild) getSelection().collapse(box.firstChild, box.firstChild.length)
for (const n of ["keydown", "keypress", "beforeinput", "input", "keyup", "paste", "compositionstart", "compositionend"])
  box.addEventListener(n, e => out.push({ n, seen: +performance.now().toFixed(2), t: +e.timeStamp.toFixed(2), key: e.key, code: e.code, keyCode: e.keyCode, repeat: e.repeat,
    shift: e.shiftKey, ctrl: e.ctrlKey, alt: e.altKey, meta: e.metaKey, type: e.inputType, data: e.data ?? e.clipboardData?.getData("text/plain"),
    transfer: e.data == null ? e.dataTransfer?.getData("text/plain") : undefined, trusted: e.isTrusted, composing: e.isComposing }), true)
setInterval(() => fetch("/log", { method: "POST", body: JSON.stringify({ focus: document.hasFocus(), value: box.value ?? box.innerText, events: out.splice(0) }) }), 200)
</script>"""
BOXES = {"textarea": "<textarea id=box rows=9 cols=70></textarea>", "editable": "<div id=box contenteditable style='min-height:9em;border:1px solid'></div>", "editable-with-a-word": "<div id=box contenteditable style='min-height:9em;border:1px solid'>Hello</div>"}
class Web(http.server.BaseHTTPRequestHandler):
    def give(self, b, kind="text/plain; charset=utf-8"): self.send_response(200); self.send_header("Content-Type", kind); self.send_header("Content-Length", str(len(b))); self.end_headers(); self.wfile.write(b)
    def do_GET(self): self.give((PAGE % BOXES[self.path[1:]]).encode() if self.path[1:] in BOXES else b"", "text/html; charset=utf-8")
    def do_POST(self):
        b = self.rfile.read(int(self.headers["Content-Length"]))
        if self.path == "/log": seen.append(json.loads(b)); self.give(b"")
        else: self.give(now["text"].encode())
    def log_message(self, *a): pass
web = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Web); threading.Thread(target=web.serve_forever, daemon=True).start(); HOME = f"http://127.0.0.1:{web.server_port}/"
hex_("commands", "init"); hex_("quit", "--force"); time.sleep(4)
src = """import { defineHexConfig } from "@hex/commands"
export default defineHexConfig({ transformations: { "said": { name: "Said", timeout: 5000,
  transform: async (text) => (await fetch("%ssaid", { method: "POST", body: text })).text() } } })
""" % HOME
(pathlib.Path.home() / ".config/hex/hex.config.ts").write_text(src)
(SUP / "transform-trust.json").write_text(json.dumps({"approved": hashlib.sha256(b"hex.config.ts\0" + src.encode() + b"\0").hexdigest()}))
f = SUP / "settings.json"; s = json.loads(f.read_text()); s["dictation_processing"]["default_mode"]["transformations"] = ["said"]; f.write_text(json.dumps(s))
subprocess.run(["open", "-a", "Hex", "--args", "app", "--hidden"])
for _ in range(60):
    time.sleep(1); c, o = hex_("status", "--json")
    if c == 0 and json.loads(o)["capture"]["state"] == "idle" and json.loads(o)["permissions"]["ready"]: break
time.sleep(3); everything = []
def line(e): return " ".join(str(x) for x in (e["seen"], e["t"], e["n"], repr(e.get("key")) if "key" in e else "", e.get("code") or "", e.get("type") or "", repr(e["data"]) if e.get("data") is not None else "", "transfer " + repr(e["transfer"]) if e.get("transfer") else "", f"keyCode {e['keyCode']}" if "keyCode" in e else "", *(m for m in ("repeat", "shift", "ctrl", "alt", "meta", "composing") if e.get(m)), "" if e["trusted"] else "NOT TRUSTED") if x != "")
for app in sorted(glob.glob("b1*/*/*.app")):
    for kind in BOXES:
        if "159" in app and kind == "editable-with-a-word": continue
        subprocess.run(["open", "-na", os.path.abspath(app), "--args", "--user-data-dir=" + os.path.abspath(f"p-{app[1:4]}-{kind}"), "--no-first-run", "--no-default-browser-check", "--use-mock-keychain", HOME + kind]); time.sleep(8)
        for name, text in TEXTS.items():
            now["text"] = text; seen.clear(); hex_("dictation", "start"); subprocess.run(["afplay", "c0.wav"]); hex_("dictation", "stop"); time.sleep(6)
            got = [e for x in list(seen) for e in x["events"]]; value = seen[-1]["value"] if seen else None; typed = [e for e in got if e["n"] == "input"]
            everything.append({"browser": app[1:14], "box": kind, "said": name, "text": text, "value": value, "events": got})
            gaps = [round(b["seen"] - a["seen"], 2) for a, b in zip(typed, typed[1:])]
            show(f"\n== {app[1:14]} {kind}, {name}: focus {seen[-1]['focus'] if seen else None}, events {len(got)}, input {len(typed)}, paste {sum(e['n'] == 'paste' for e in got)}, most letters in one input {max([len(e.get('data') or '') for e in typed], default=0)}, ms between inputs {min(gaps, default=None)} to {max(gaps, default=None)}, arrived {text in (value or '')}")
            for e in got[:14]: show("  ", line(e))
            pathlib.Path("events.json").write_text(json.dumps(everything, ensure_ascii=False))
        subprocess.run(["pkill", "-f", "user-data-dir=" + os.path.abspath(f"p-{app[1:4]}-{kind}")]); time.sleep(3)
show(hex_("quit", "--force"))

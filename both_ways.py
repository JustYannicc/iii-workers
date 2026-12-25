"""Voice 0.3.12 with speech presets and the new build, in turn on the same saved settings.

both_ways.py ENGINE OLD NEW STAND_IN   Everything in it is made up.
"""
import base64, copy, hashlib, io, json, math, os, re, signal, socket, struct, subprocess, sys, time, traceback, wave
from pathlib import Path
from tempfile import TemporaryDirectory

ENGINE, OLD, NEW, STAND_IN = [str(Path(a).resolve()) for a in sys.argv[1:5]]
ID = "default-voice"
SPEECH = "voice-speech-" + hashlib.sha256(ID.encode()).hexdigest()[:48]
home = TemporaryDirectory(); H = Path(home.name)
env = {"HOME": str(H), "PATH": os.environ["PATH"], "III_TELEMETRY_ENABLED": "false", "NO_COLOR": "1"}
SEED = """
setup_completed: true
stt:
  backend: whisper_cpp
  whisper_cpp: {model: whisper-large-v3-turbo, language: auto, device: cpu}
  cleanup: {enabled: false}
tts:
  backend: router
  router: {model: "sherpa::voice-one", voice: F1, format: wav}
speech:
  default_language: en
  languages: {en: {speak: english}, de: {speak: deutsch}}
  presets:
    english: {label: One, fallback: fail, chain: [{model: "sherpa::voice-one", voice: F1}]}
    deutsch: {label: Two, fallback: fail, chain: [{model: "sherpa::voice-two", voice: two}]}
"""
(H / "seed.yaml").write_text(SEED)
(H / "named.yaml").write_text(SEED + "dictionary: {worker: dictionary}\n")
with socket.socket() as s:
    s.bind(("127.0.0.1", 0)); port = s.getsockname()[1]
url = f"ws://127.0.0.1:{port}"
(H / "config.yaml").write_text(f"workers:\n  - name: iii-worker-manager\n    config:\n      host: 127.0.0.1\n      port: {port}\n")

def call(fn, **data):
    r = subprocess.run([ENGINE, "call", "--no-follow", "--engine", url, fn, "--json", json.dumps(data)],
                       env=env, cwd=H, timeout=40, text=True, capture_output=True)
    if r.returncode: raise RuntimeError((r.stderr or r.stdout).strip()[:700])
    return json.loads(r.stdout)

def stored(entry=ID): return call("configuration::get", id=entry, raw=True)["value"]
def preset_of(name):
    """What voice::presets::set takes back: get answers its id and languages beside it."""
    return {k: v for k, v in call("voice::presets::get", id=name).items() if k not in ("id", "languages")}
def put(value, entry=ID): call("configuration::set", id=entry, value=value)

def tone():
    """One second of a 440 Hz tone, 16 kHz mono."""
    out = io.BytesIO()
    with wave.open(out, "wb") as w:
        w.setnchannels(1); w.setsampwidth(2); w.setframerate(16000)
        w.writeframes(b"".join(struct.pack("<h", int(8000 * math.sin(2 * math.pi * 440 * i / 16000))) for i in range(16000)))
    return base64.b64encode(out.getvalue()).decode()
TONE = tone()

class Voice:
    running = []
    def __init__(self, binary, name=ID, seed="seed.yaml", wrap=()):
        Voice.running.append(self)
        self.log = open(H / "voice.log", "w+")
        self.p = subprocess.Popen([*wrap, binary, "--url", url, "--config", seed], cwd=H, stdout=self.log, stderr=subprocess.STDOUT, start_new_session=True,
                                  env={**env, "III_CONFIG_NAME": name, "OTEL_ENABLED": "false"})
        self.up = False
        for _ in range(100):
            if self.p.poll() is not None: return
            try:
                call("voice::settings::get")
                # A Voice left over from before would answer too: this one must have said so itself.
                if self.ready(): self.up = True; return
                time.sleep(0.2)
            except RuntimeError: time.sleep(0.2)
    def ready(self):
        return "voice worker ready" in (H / "voice.log").read_text(errors="replace")
    def said(self):
        self.log.flush(); self.log.seek(0)
        lines = [re.sub(r"\x1b\[[0-9;]*m", "", l).strip() for l in self.log.read().splitlines() if l.strip()]
        return " | ".join(lines[-3:])[-500:]
    def stop(self):
        def group(sig):   # with strace in front, Voice is its child
            try: os.killpg(self.p.pid, sig)
            except ProcessLookupError: pass
        group(signal.SIGTERM)
        try: self.p.wait(8)
        except subprocess.TimeoutExpired: pass
        group(signal.SIGKILL); self.p.wait()
        for _ in range(50):
            try: call("voice::settings::get")
            except RuntimeError: return
            time.sleep(0.2)
        raise RuntimeError("a stopped Voice still answers")

def starts(binary, **kw):
    v = Voice(binary, **kw); said = v.said(); up = v.up; v.stop(); return up, said

def paths(a, b, at=""):
    if isinstance(a, dict) and isinstance(b, dict):
        for k in sorted({*a, *b}):
            yield from paths(a.get(k, "(none)"), b.get(k, "(none)"), f"{at}.{k}" if at else k)
    elif a != b: yield f"{at}: {json.dumps(a)} -> {json.dumps(b)}"

class part:
    """One part: what breaks in it is said and counted, and the next part still runs."""
    def __init__(self, text): self.text = text
    def __enter__(self): print(f"\n== {self.text}", flush=True)
    def __exit__(self, kind, error, trace):
        for v in Voice.running: v.stop() if v.p.poll() is None else None
        Voice.running.clear()
        if error is None or not isinstance(error, Exception): return False
        traceback.print_exception(kind, error, trace, file=sys.stdout)
        check(False, f"this part ran to its end: {self.text}")
        return True
def check(ok, what):
    print(("ok   " if ok else "FAIL ") + what, flush=True)
    if not ok: failures.append(what)
failures = []

engine = subprocess.Popen([ENGINE, "--no-update-check", "--config", "config.yaml"], cwd=H, env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
for _ in range(100):
    try: socket.create_connection(("127.0.0.1", port), 0.3).close(); break
    except OSError: time.sleep(0.1)
stand_in = subprocess.Popen(["node", STAND_IN, url], cwd=H, env=env)
time.sleep(2)
try:
    print(subprocess.run([ENGINE, "--version"], env=env, text=True, capture_output=True).stdout.strip())
    with part("the old version fills the entry, a preset is changed"):
        v = Voice(OLD); check(v.up, "0.3.12 starts")
        preset = preset_of("deutsch")
        preset["label"] = "Two, edited"
        call("voice::presets::set", id="deutsch", preset=preset)
        e0 = stored(); v.stop()
        print("keys:", sorted(e0), "speech version", e0["speech"].get("version"))
        check(e0["speech"]["presets"]["deutsch"]["label"] == "Two, edited", "the entry holds the edited preset")

    with part("the new version on that entry"):
        v = Voice(NEW); check(v.up, "the new version starts: " + ("" if v.up else v.said()))
        check(stored() == e0, "it leaves the entry as it was")
        live = call("voice::settings::get"); copy_ = stored(SPEECH)["speech"]
        norm = lambda s: {k: x for k, x in s.items() if x not in ({}, [], None)}
        check(norm(live) == norm(e0["speech"]) == norm(copy_), "presets, languages and speed are the same, and copied to an entry of their own")
        for line in paths(norm(e0["speech"]), norm(live)): print("     ", line)
        doctor = call("voice::doctor"); print("     doctor:", json.dumps({k: doctor.get(k) for k in ("version", "dictionary")}))
        v.stop()
        up, said = starts(OLD); check(up and stored() == e0, "back to 0.3.12 with nothing chosen: it starts, entry unchanged " + ("" if up else said))

    with part("live words chosen in the new version, with voice::choices::set"):
        v = Voice(NEW)
        done = call("voice::choices::set", **{"for": "listening", "option": "service:sherpa", "model": "parakeet-demo", "live_words": True, "live_words_from": "service:sherpa"})
        check(done["applied"] is True and done["listening"]["live_words"]["on"] is True and done["listening"]["live_words"]["from"] == "service:sherpa", "chosen, live words on")
        e1 = stored(); print("     what it wrote:"); [print("       ", l) for l in paths(e0, e1)]
        v.stop(); v = Voice(NEW); check(v.up and stored() == e1, "a restart of the new version keeps the choice"); v.stop()
        up, said = starts(OLD); print("     0.3.12 on it:", "starts" if up else "REFUSES", "|", "" if up else said)
        choice_refused = not up
        check(stored() == e1, "the old version changed nothing by trying")

    with part("each new field alone on the old entry: does 0.3.12 start?"):
        def with_(path, value):
            e = copy.deepcopy(e0); at = e
            for k in path[:-1]: at = at.setdefault(k, {})
            at[path[-1]] = value; return e
        refused = []
        for path, value in [
            (("stt", "live_words"), True), (("stt", "live_words_from"), "service:sherpa"), (("stt", "chosen"), True),
            (("tts", "chosen"), True), (("tts", "router", "voice_name"), "One"), (("dictionary",), {"worker": "dictionary"}),
            (("unload_after_minutes",), 5), (("added",), {"workers": ["provider-sherpa"], "keys": []}),
            (("stt", "backend"), "off"), (("tts", "backend"), "off"), (("stt", "backend"), "router")]:
            put(e0); e = with_(path, value)
            starts(NEW); put(e)      # the schema of the new version takes it, and no worker is there to change it
            up, said = starts(OLD)
            name = ".".join(path) + ("=" + value if path[-1] == "backend" else "")
            if not up: refused.append(name)
            print(f"     {name}: 0.3.12 {'starts' if up else 'REFUSES'} {'' if up else said[-230:]}")
        print("     REFUSED:", refused)

    with part("the way back: only those fields taken out"):
        e = copy.deepcopy(e1)
        for f in ("live_words", "live_words_from", "chosen"): e["stt"].pop(f, None)
        e["tts"].pop("chosen", None); e["tts"].get("router", {}).pop("voice_name", None)
        for f in ("dictionary", "unload_after_minutes", "added"): e.pop(f, None)
        starts(NEW); put(e)
        up, said = starts(OLD); check(up, "0.3.12 starts, listening with the router's model " + ("" if up else said))

    with part("the way back: the saved entry put back"):
        starts(NEW); put(e1); v = Voice(NEW); check(v.up, "the new version runs with the choice"); put(e0); time.sleep(1); v.stop()
        up, said = starts(OLD); check(up and stored() == e0, "put back while the new version runs, 0.3.12 starts on it")
        starts(NEW); put(e1); starts(OLD); put(e0)
        up, said = starts(OLD); check(up and stored() == e0, "put back after 0.3.12 refused, it starts " + ("" if up else said))

    with part("presets changed after the upgrade"):
        v = Voice(NEW); p = preset_of("deutsch"); p["label"] = "Edited in the new version"
        call("voice::presets::set", id="deutsch", preset=p); check(stored() == e0, "the new version writes them to the entry of their own only"); v.stop()
        v = Voice(OLD); s = call("voice::settings::get"); check(v.up and s["presets"]["deutsch"]["label"] == "Two, edited", "0.3.12 starts and reads the presets of before the upgrade")
        s["speed"] = 1.3; call("voice::settings::set", settings=s); v.stop()
        v = Voice(NEW); s = call("voice::settings::get"); print("     next upgrade: label", s["presets"]["deutsch"]["label"], "speed", s["speed"])
        check(s["speed"] != 1.3, "the next upgrade does not take over what 0.3.12 changed meanwhile"); v.stop()

    with part("a seed file that names a dictionary, first start"):
        v = Voice(NEW, name="first-new", seed="named.yaml"); check(v.up and stored("first-new").get("dictionary") == {"worker": "dictionary"}, "the new version takes it"); v.stop()
        v = Voice(OLD, name="first-old", seed="named.yaml"); print("     0.3.12:", "starts," if v.up else "refuses,", "presets", list(call("voice::settings::get").get("presets", {})) if v.up else "", "|", v.said()[:300]); v.stop()

    with part("nothing chosen: what each version connects to, and what it puts on disk"):
        for label, binary in (("0.3.12", OLD), ("new", NEW)):
            before = {str(p) for p in H.rglob("*") if p.is_file()}
            trace = H / f"trace-{label}"; Path(H / "empty.yaml").write_text("{}\n")
            v = Voice(binary, name=f"empty-{label.replace('.', '-')}", seed="empty.yaml", wrap=("strace", "-f", "-qq", "-e", "trace=connect,sendto", "-o", str(trace)))
            check(v.up, f"{label} starts with defaults: " + ("" if v.up else v.said())); time.sleep(20)
            check(f"htons({port})" in trace.read_text(errors="replace"), f"{label}: the trace holds its connection to the engine")
            print(f"     {label}, version it says:", call("voice::doctor").get("version"))
            def seen():
                text = trace.read_text(errors="replace")
                to = set(re.findall(r'sin_port=htons\((\d+)\), sin_addr=inet_addr\("([^"]+)"\)', text)) | set(re.findall(r'sin6_port=htons\((\d+)\).*?inet_pton\(AF_INET6, "([^"]+)"', text))
                return sorted(f"{a}:{p}" for p, a in to if int(p) != port)
            print(f"     {label}, idle 20 s:", seen() or "nothing but the engine")
            files = sorted(str(p.relative_to(H)) for p in H.rglob("*") if p.is_file() and str(p) not in before and "trace" not in p.name)
            print(f"     {label}, new files:", files)
            if label == "new":
                check(not seen(), "the new version reaches nobody but the engine by itself")
                try: call("voice::transcribe", audio_base64=TONE); print("     transcribe answered")
                except RuntimeError as e: print("     transcribe, nothing installed:", str(e)[:330])
                check(not seen(), "asked to transcribe with nothing installed, it downloads nothing")
                call("voice::choices::list"); time.sleep(1); print("     after voice::choices::list (what Voice's page asks):", seen())
            v.stop()
finally:
    stand_in.kill(); engine.terminate()
print("\nFAILED:" if failures else "\nALL AS EXPECTED", *failures, sep="\n  ")
sys.exit(bool(failures))

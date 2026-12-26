"""The android worker on a real emulator. Also writes down what adb and Android really answer."""
import base64, json, os, pathlib, signal, subprocess, sys, threading, time

III, WORKER, OUT = os.environ["III"], os.environ["WORKER"], pathlib.Path(os.environ["OUT"])
OUT.mkdir(exist_ok=True)
URL, ADB = "ws://127.0.0.1:49778", os.environ["ANDROID_HOME"] + "/platform-tools/adb"
OURS = {**os.environ, "ANDROID_ADB_SERVER_PORT": "5137", "ADB_USB": "0", "ADB_EMU": "0", "ADB_MDNS": "0", "ADB_MDNS_AUTO_CONNECT": "0"}
work = pathlib.Path("work"); work.mkdir(exist_ok=True)
(work / "config.yaml").write_text("workers:\n  - name: iii-worker-manager\n    config:\n      port: 49778\n")
failed, me = [], {"udid": "Try_Phone"}


def call(fn, wait=200, **payload):
    done = subprocess.run([III, "call", "--engine", URL, "--timeout-ms", str(wait * 1000), f"android::{fn}", "--json", json.dumps(payload)],
                          capture_output=True, text=True)
    return (None, (done.stderr + done.stdout).strip()) if done.returncode else (json.loads(done.stdout), None)


def check(what, good, more=""):
    print(("ok    " if good else "FAIL  ") + what, "" if good else f"\n      {str(more)[:600]}", flush=True)
    if not good: failed.append(what)


def ok(what, answer):
    check(what, answer[1] is None, answer[1]); return answer[0] or {}


def refused(what, words, answer):
    check(what, answer[1] is not None and words in answer[1], answer)


def state():
    devices = (call("devices::list")[0] or {}).get("devices", [])
    return next((d["state"] for d in devices if d["udid"] == "Try_Phone"), None)


def start_worker():
    log = open(OUT / "worker.log", "a")
    w = subprocess.Popen([WORKER, "--url", URL], cwd=work, stdout=log, stderr=log)
    for _ in range(60):
        if state(): break
        time.sleep(1)
    return w


def record(name, *args):
    done = subprocess.run([ADB, *args], capture_output=True, env=OURS, timeout=60)
    (OUT / f"adb-{name}.txt").write_bytes(b"$ adb " + " ".join(args).encode() + b"\n-- exit %d\n-- out\n" % done.returncode + done.stdout[:4000] + b"\n-- err\n" + done.stderr[:4000])
    return done


def questions(s, w, h):
    """What a recording, two fingers, other letters and a protected window would need. Answers only, no checks."""
    def ask(name, *args): out = record("q-" + name, *s, *args); print(f"      ? {name}: {(out.stdout + out.stderr)[:160]!r}", flush=True); return out
    def shell(name, line): return ask(name, "shell", line)
    for what in ("screenrecord", "event", "event send", "event text", "event mouse"): ask("help-" + what.replace(" ", "-"), "emu", "help", *what.split())
    ask("screenrecord-options", "emu", "help", "screenrecord", "start"); shell("device-screenrecord", "screenrecord --help 2>&1")
    # the emulator's own recorder, longer than three minutes, without a window
    film = (OUT / "emulator.webm").resolve(); ask("record-start", "emu", "screenrecord", "start", "--time-limit", "600", str(film))
    for i in range(6): call("gesture", kind="swipe", x=w / 2, y=h * .7, to_x=w / 2, to_y=h * .3, **me); time.sleep(1)
    ask("record-stop", "emu", "screenrecord", "stop"); time.sleep(3)
    print("      ? film:", film.exists() and (film.stat().st_size, film.read_bytes()[:48]))
    # Android's own, without its three minutes
    shell("record-device", "screenrecord --time-limit 0 /data/local/tmp/q.mp4 & sleep 6; kill -2 $!; wait; ls -l /data/local/tmp/q.mp4")
    subprocess.run([ADB, *s, "pull", "/data/local/tmp/q.mp4", str(OUT / "device.mp4")], env=OURS, capture_output=True, timeout=60)
    # two fingers through the console, with Android's own overlay that counts them
    ask("event-types", "emu", "event", "types"); ask("event-codes", "emu", "event", "codes", "EV_ABS"); shell("getevent", "getevent -lp")
    shell("overlay", "settings put system pointer_location 1"); time.sleep(2)
    def fingers(*points):
        out = []
        for slot, (x, y, down) in enumerate(points):
            out += [f"EV_ABS:ABS_MT_SLOT:{slot}", f"EV_ABS:ABS_MT_TRACKING_ID:{slot + 1 if down else -1}"]
            if down: out += [f"EV_ABS:ABS_MT_POSITION_X:{round(x * 32767 / w)}", f"EV_ABS:ABS_MT_POSITION_Y:{round(y * 32767 / h)}", "EV_ABS:ABS_MT_PRESSURE:1024"]
        return out + ["EV_SYN:0:0"]
    heard = subprocess.Popen([ADB, *s, "shell", "timeout 8 getevent -lt"], env=OURS, stdout=subprocess.PIPE, stderr=subprocess.STDOUT); time.sleep(2)
    ask("two-down", "emu", "event", "send", *fingers((w * .4, h * .5, True), (w * .6, h * .5, True)))
    for d in (.15, .2, .3): ask("two-move", "emu", "event", "send", *fingers((w * (.5 - d), h * .5, True), (w * (.5 + d), h * .5, True)))
    shot = record("q-two-screen", *s, "exec-out", "screencap -p").stdout; (OUT / "two-fingers.png").write_bytes(shot)
    ask("two-up", "emu", "event", "send", *fingers((0, 0, False), (0, 0, False)))
    (OUT / "getevent.txt").write_bytes(heard.communicate(timeout=20)[0][:20000]); shell("overlay-off", "settings put system pointer_location 0")
    # letters a US keyboard doesn't have
    call("apps::launch", bundle_id="com.android.settings", **me); time.sleep(3); call("gesture", kind="tap", x=w / 2, y=h * .17, **me); time.sleep(3)
    field = "uiautomator dump /data/local/tmp/q.xml >/dev/null; grep -o 'class=\"android.widget.EditText\"\\|text=\"[^\"]*\"' /data/local/tmp/q.xml | head -5"
    shell("dead-key", "input keycombination 57 49; input keyevent 49; input keycombination 57 33; input keyevent 33; input keycombination 57 47"); time.sleep(1); shell("dead-key-field", field)
    ask("event-text", "emu", "event", "text", "gr\u00fc\u00dfe"); time.sleep(1); shell("event-text-field", field)
    shell("input-text", "input text 'gr\u00fc'"); time.sleep(1); shell("input-text-field", field)
    shell("clipboard", "cmd clipboard 2>&1; cmd clipboard help 2>&1 | head -20"); shell("ime", "ime list -s; cmd input_method help 2>&1 | head -5")
    # a window that forbids pictures: choosing a PIN
    shell("secure-start", "am start -a android.app.action.SET_NEW_PASSWORD 2>&1"); time.sleep(4); call("gesture", kind="tap", x=w / 2, y=h * .45, **me); time.sleep(4)
    shell("secure-window", "dumpsys window windows | grep -E 'Window #|SECURE' | head -30"); shell("secure-focus", "dumpsys window | grep -E 'mCurrentFocus|mFocusedApp'")
    (OUT / "secure.png").write_bytes(record("q-secure-screen", *s, "exec-out", "screencap -p").stdout); call("button", button="home", **me); time.sleep(2)


log = open(OUT / "engine.log", "w")
engine = subprocess.Popen([III, "--no-update-check", "--config", "config.yaml"], cwd=work, stdout=log, stderr=log)
time.sleep(3)
worker = start_worker()
try:
    check("the virtual device is listed and shut down", state() == "Shutdown", call("devices::list"))
    began = time.time(); started = call("devices::boot", **me)
    if started[1] and "not enough room" in started[1]:
        print("this machine is small:", started[1])
        started = call("devices::boot", anyway=True, **me)
    device = ok("it starts", started)
    for _ in range(150):
        if state() == "Booted": break
        time.sleep(2)
    check(f"Android runs ({time.time() - began:.0f}s)", state() == "Booted", device)
    time.sleep(20)
    shot = ok("a picture", call("screenshot", **me)); (OUT / "shot.json").write_text(json.dumps(shot.get("details")))
    w, h = shot["details"]["width"], shot["details"]["height"]

    serial = next(l.split()[0] for l in subprocess.run([ADB, "devices"], capture_output=True, text=True, env=OURS).stdout.splitlines()[1:] if l.strip())
    s = ("-s", serial)
    record("version", "version"); record("devices", "devices", "-l"); record("get-state", *s, "get-state")
    record("up", *s, "shell", "getprop sys.boot_completed; pm path android"); record("avd-name", *s, "emu", "avd", "name")
    record("missing", "-s", "emulator-5999", "get-state"); record("wm-size", *s, "shell", "wm size")
    record("monkey-missing", *s, "shell", "monkey -p com.example.nothing -c android.intent.category.LAUNCHER 1 2>&1; true")
    record("monkey", *s, "shell", "monkey -p com.android.settings -c android.intent.category.LAUNCHER 1 2>&1; true")
    record("am-missing", *s, "shell", "am start -a android.intent.action.VIEW -d 'nosuch://x' 2>&1")
    raw = record("screencap", *s, "exec-out", "screencap 2>/dev/null").stdout
    (OUT / "adb-screencap.txt").write_text(f"{len(raw)} bytes, first 16: {raw[:16].hex(' ')}\n")
    check("the header is one we read", len(raw) - w * h * 4 in (12, 16), (len(raw), w, h))
    t = [time.time()]
    for i in range(10): record("motionevent", *s, "shell", f"input motionevent MOVE {i} 5; echo $?")
    print(f"      input motionevent: {(time.time() - t[0]) * 100:.0f} ms each, adb's own start included")

    ok("Settings opens", call("apps::launch", bundle_id="com.android.settings", **me)); time.sleep(5)
    def picture(name):
        m = ok(f"picture: {name}", call("screenshot", include_image=False, **me))["details"]["media"]["name"]
        data = base64.b64decode(call("media::read", name=m)[0]["data"]); (OUT / f"{name}.png").write_bytes(data); return data
    before = picture("settings")
    began = time.time(); ok("a swipe", call("gesture", kind="swipe", x=w / 2, y=h * .8, to_x=w / 2, to_y=h * .3, **me)); print(f"      {time.time() - began:.1f}s with the call"); time.sleep(2)
    check("the screen moved", picture("swiped") != before)
    ok("home", call("button", button="home", **me)); time.sleep(2)
    ok("a link opens", call("open-url", url="https://example.com/?a=1&b='2'", **me)); time.sleep(8); picture("link")
    refused("a link nothing opens says why", "resolve", call("open-url", url="nosuch://x", **me))
    refused("no such app says so", "no such app", call("apps::launch", bundle_id="com.example.nothing", **me))
    ok("Settings' search", call("apps::launch", bundle_id="com.android.settings", **me)); time.sleep(4)
    ok("tap on search", call("gesture", kind="tap", x=w / 2, y=h * .17, **me)); time.sleep(4)
    ok("typing", call("type", text="wi-fi 100% sure's $HOME", **me)); time.sleep(3); picture("typed")
    ok("select all", call("key", keys=["cmd", "a"], **me)); time.sleep(1); picture("selected")
    refused("two fingers are refused", "two fingers", call("gesture", kind="pinch", x=w / 2, y=h / 2, from_distance=100, to_distance=400, **me))

    tap = dict(kind="tap", x=w / 2, y=h / 2, **me)
    taken = ok("a person takes control", call("control", seconds=60, holder="a", **me))
    check("it is theirs", (taken or {}).get("control", {}).get("yours") is True, taken)
    refused("a tap is refused", "a person has control", call("gesture", **tap)); refused("a picture too", "a person has control", call("screenshot", **me))
    ok("their own tap isn't", call("gesture", holder="a", **tap)); ok("given back", call("control", seconds=0, holder="a", **me))
    slow = []; t = threading.Thread(target=lambda: slow.append(call("gesture", kind="swipe", x=w / 2, y=h * .8, to_x=w / 2, to_y=h * .3, duration_ms=15000, **me)))
    t.start(); time.sleep(3); began = time.time(); ok("control in the middle of a swipe", call("control", seconds=5, holder="a", **me)); took = time.time() - began; t.join()
    check(f"the swipe stopped ({took:.1f}s)", slow[0][1] and "took control" in slow[0][1] and took < 6, slow); time.sleep(8)

    try:
        questions(s, w, h)
    except Exception as e:  # what is asked here is for later steps: it fails nothing
        print("      the questions broke off:", repr(e)[:300])

    subprocess.run([ADB, "kill-server"], env=OURS, capture_output=True); ok("after killall adb a picture still comes", call("screenshot", include_image=False, **me))
    worker.send_signal(signal.SIGTERM); worker.wait(30); worker = start_worker()
    for _ in range(30):
        if state() == "Booted": break
        time.sleep(1)
    check("found again after a restart", state() == "Booted", state()); ok("and drivable", call("gesture", **tap))
    other = subprocess.run([ADB, "devices"], capture_output=True, text=True).stdout
    (OUT / "everybodys-adb.txt").write_text(other); check("everybody's adb server doesn't see it", "emulator" not in other, other)
    ok("it shuts down", call("devices::shutdown", **me)); check("and is gone", state() == "Shutdown", state())
finally:
    worker.terminate(); worker.wait(30); engine.terminate(); engine.wait(30)
print("\nworker log, last lines:\n" + "\n".join((OUT / "worker.log").read_text().splitlines()[-25:]))
sys.exit(f"{len(failed)} failed: {failed}" if failed else 0)

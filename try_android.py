"""The android worker on a real emulator. Also writes down what adb and Android really answer."""
import base64, html, json, os, re, pathlib, signal, subprocess, sys, threading, time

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


def questions(s, w, h, form, fields):
    """Two fingers, other letters, the recorder's file and a protected window. Answers only, no checks."""
    def ask(name, *args): out = record("q-" + name, *s, *args); print(f"      ? {name}: {(out.stdout + out.stderr)[:200]!r}", flush=True); return out
    def shell(name, line): return ask(name, "shell", line)
    def shot(name): (OUT / f"{name}.png").write_bytes(subprocess.run([ADB, *s, "exec-out", "screencap", "-p"], capture_output=True, env=OURS, timeout=90).stdout)
    # letters a US keyboard doesn't have
    for name, line in (("alt-letters", "input keycombination 57 49; input keyevent 49; input keycombination 57 33; input keyevent 33; input keycombination 57 47"),):
        form(); shell(name, line); time.sleep(3); print(f"      ? {name}, the fields: {fields()}", flush=True)
    form(); ask("event-text", "emu", "event", "text", "gr\u00fc\u00dfe \u65e5"); time.sleep(3); print(f"      ? event-text, the fields: {fields()}", flush=True)
    call("button", button="home", **me); time.sleep(3)
    # two fingers: held until Android had time to see them, with its own counter on the screen
    shell("overlay", "settings put system pointer_location 1"); time.sleep(6)
    def fingers(*points):
        out = []
        for slot, (x, y, down) in enumerate(points):
            out += [f"EV_ABS:ABS_MT_SLOT:{slot}", f"EV_ABS:ABS_MT_TRACKING_ID:{slot + 1 if down else -1}"]
            if down: out += [f"EV_ABS:ABS_MT_POSITION_X:{round(x * 32767 / w)}", f"EV_ABS:ABS_MT_POSITION_Y:{round(y * 32767 / h)}", "EV_ABS:ABS_MT_PRESSURE:1024"]
        return out + ["EV_SYN:0:0"]
    ask("one-down", "emu", "event", "send", *fingers((w * .4, h * .5, True))); time.sleep(4); shot("one-finger"); ask("one-up", "emu", "event", "send", *fingers((0, 0, False))); time.sleep(2)
    ask("two-down", "emu", "event", "send", *fingers((w * .4, h * .5, True), (w * .6, h * .5, True))); time.sleep(4); shot("two-fingers-down")
    shell("two-input", "dumpsys input | grep -iE -A12 'TouchStatesByDisplay|Touched windows' | head -40"); shell("which-screen", "dumpsys input | grep -iE 'virtio_input_multi_touch_1$|AssociatedDisplay|Viewport INTERNAL' | head")
    for d in (.15, .2, .3): ask("two-move", "emu", "event", "send", *fingers((w * (.5 - d), h * .5, True), (w * (.5 + d), h * .5, True))); time.sleep(.3)
    time.sleep(4); shot("two-fingers-apart"); ask("two-up", "emu", "event", "send", *fingers((0, 0, False), (0, 0, False))); time.sleep(3); shot("two-fingers-up")
    shell("overlay-off", "settings put system pointer_location 0")
    # the emulator's own recorder: does the file play, and how long is it
    film = (OUT / "emulator.webm").resolve(); ask("record-start", "emu", "screenrecord", "start", "--time-limit", "600", str(film)); began = time.time()
    for i in range(4): call("gesture", kind="swipe", x=w / 2, y=h * .7, to_x=w / 2, to_y=h * .3, **me); time.sleep(1)
    ask("record-again", "emu", "screenrecord", "start", str(film.with_name("second.webm"))); ask("record-stop", "emu", "screenrecord", "stop"); took = time.time() - began; time.sleep(4); ask("record-stop-again", "emu", "screenrecord", "stop")
    probe = subprocess.run(["ffprobe", "-v", "error", "-count_frames", "-show_entries", "stream=codec_name,width,height,nb_read_frames:format=duration", "-of", "json", str(film)], capture_output=True, text=True)
    print(f"      ? film of {took:.0f}s: {' '.join((probe.stdout + probe.stderr).split())}", flush=True)
    # a window that forbids pictures: choosing a PIN
    shell("secure-start", "am start -W -a android.app.action.SET_NEW_PASSWORD 2>&1"); time.sleep(8); shell("wait", "input keyevent 0"); shot("secure-list")
    xml = shell("secure-dump", "uiautomator dump /data/local/tmp/q.xml >/dev/null 2>&1; cat /data/local/tmp/q.xml").stdout.decode(errors="replace")
    pin = re.search(r'<node [^>]*text="PIN[^>]*bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"', xml)
    if pin: x1, y1, x2, y2 = map(int, pin.groups()); call("gesture", kind="tap", x=(x1 + x2) / 2, y=(y1 + y2) / 2, **me); time.sleep(8)
    shell("secure-window", "dumpsys window windows | grep -E 'Window #|SECURE' | head -30"); shell("secure-focus", "dumpsys window | grep -E 'mCurrentFocus|mFocusedApp'"); shot("secure")
    call("button", button="home", **me); time.sleep(2)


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
    sh = lambda line: subprocess.run([ADB, *s, "shell", line], capture_output=True, text=True, env=OURS, timeout=90).stdout
    def fields():
        """What the text fields on the screen hold, as Android tells it; asked again while it is busy."""
        for _ in range(8):
            xml = sh("uiautomator dump /data/local/tmp/q.xml >/dev/null 2>&1; cat /data/local/tmp/q.xml; rm -f /data/local/tmp/q.xml")
            found = [html.unescape(re.search(r' text="([^"]*)"', node)[1]) for node in re.findall(r"<node [^>]*EditText[^>]*>", xml)]
            if found: return found
            time.sleep(3)
        return []
    def form():
        """A new contact: a page of text fields, the first one in focus."""
        sh("am force-stop com.google.android.contacts; am force-stop com.android.contacts; am start -W -a android.intent.action.INSERT -t vnd.android.cursor.dir/contact"); time.sleep(6)
        xml = sh("uiautomator dump /data/local/tmp/q.xml >/dev/null 2>&1; cat /data/local/tmp/q.xml")
        nodes = re.findall(r"<node [^>]*EditText[^>]*>", xml); print("      fields on the page:", len(nodes), flush=True)
        if nodes:
            x1, y1, x2, y2 = map(int, re.search(r'bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"', nodes[0]).groups()); call("gesture", kind="tap", x=(x1 + x2) / 2, y=(y1 + y2) / 2, **me); time.sleep(3)
    form(); text = "wi-fi 100% sure's $HOME"
    ok("typing", call("type", text=text, **me)); time.sleep(4); picture("typed"); now = fields(); check("the field holds exactly that", text in now, now)
    ok("select all", call("key", keys=["cmd", "a"], **me)); time.sleep(1); ok("and type over it", call("type", text="x", **me)); time.sleep(3); now = fields(); check("so it was selected", "x" in now, now)
    ok("backspace", call("key", keys=["backspace"], **me)); time.sleep(2); now = fields(); check("it is gone", bool(now) and "x" not in now, now)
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
        questions(s, w, h, form, fields)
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

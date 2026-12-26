"""ios-simulator on a real simulator: who has control, and does touching work here at all."""
import base64, glob, json, os, pathlib, subprocess, sys, threading, time

III, WORKER, OUT = os.environ["III"], os.environ["WORKER"], pathlib.Path(os.environ["OUT"])
OUT.mkdir(exist_ok=True)
URL = "ws://127.0.0.1:49777"
work = pathlib.Path("work"); work.mkdir(exist_ok=True)
(work / "config.yaml").write_text("workers:\n  - name: iii-worker-manager\n    config:\n      port: 49777\n")
failed = []


def call(fn, wait=180, **payload):
    done = subprocess.run([III, "call", "--engine", URL, "--timeout-ms", str(wait * 1000), f"ios-simulator::{fn}",
                           "--json", json.dumps(payload)], capture_output=True, text=True)
    if done.returncode:
        return None, (done.stderr + done.stdout).strip()
    return json.loads(done.stdout), None


def check(what, good, more=""):
    print(("ok    " if good else "FAIL  ") + what, "" if good else f"\n      {str(more)[:600]}", flush=True)
    if not good:
        failed.append(what)


def ok(what, answer):
    check(what, answer[1] is None, answer[1])
    return answer[0]


def busy(what, answer):
    check(what, answer[1] is not None and "a person has control" in answer[1], answer)


logs = [open(OUT / f"{n}.log", "w") for n in ("engine", "worker")]
engine = subprocess.Popen([III, "--no-update-check", "--config", "config.yaml"], cwd=work, stdout=logs[0], stderr=logs[0])
time.sleep(3)
worker = subprocess.Popen([WORKER, "--url", URL], cwd=work, stdout=logs[1], stderr=logs[1])
try:
    for _ in range(60):
        runtimes, error = call("runtimes", 60)
        if runtimes: break
        time.sleep(1)
    check("the worker answers", bool(runtimes), error)
    ios = [r for r in runtimes["runtimes"] if r["name"].startswith("iOS")][-1]
    phone = [t for t in ios["device_types"] if t["product_family"] == "iPhone"][-1]
    there = call("devices::list")[0]["devices"]
    print(f"{ios['name']}, {phone['name']}, {len(there)} simulators came with the machine")
    made = ok("creating works beside Xcode's own", call("devices::create", name="Try", device_type=phone["identifier"], runtime=ios["identifier"]))
    check("the machine has ten or more, so main would have refused", len(there) >= 10, len(there))
    me = {"udid": made["device"]["udid"]}
    started = call("devices::boot", 600, **me)
    if started[1] and "not enough room" in started[1]:
        print("this machine is small:", started[1])
        started = call("devices::boot", 600, anyway=True, **me)
    ok("it boots", started)
    ok("it opens", call("open", 600, **me))
    for _ in range(60):
        shot, error = call("screenshot", 120, include_image=False, **me)
        if shot: break
        time.sleep(3)
    check("a picture", bool(shot), error)
    w, h = shot["details"]["width"], shot["details"]["height"]
    time.sleep(30)  # the first start keeps drawing for a while

    A, B = {"holder": "window-a"}, {"holder": "window-b"}
    tap = dict(kind="tap", x=w / 2, y=h / 2, **me)
    ok("without control anybody taps", call("gesture", **tap))
    taken = ok("A takes control", call("control", seconds=60, **me, **A))
    check("and is told it is theirs", (taken or {}).get("control", {}).get("yours") is True, taken)
    busy("a tap without the word is refused", call("gesture", **tap))
    busy("typing too", call("type", text="x", **me))
    busy("a picture too", call("screenshot", **me))
    busy("shutting down too", call("devices::shutdown", **me))
    ok("A taps", call("gesture", **tap, **A))
    listed = [d for d in call("devices::list", **B)[0]["devices"] if d["udid"] == me["udid"]][0]
    check("B's list says somebody has it", listed.get("control", {}).get("yours") is False, listed)
    renewed = ok("a touch of B's takes nothing", call("control", seconds=60, if_free=True, **me, **B))
    check("A keeps it", ((renewed or {}).get("control") or {}).get("yours") is False, renewed)
    ok("B takes over", call("control", seconds=60, **me, **B))
    busy("now A is refused", call("gesture", **tap, **A))
    given = ok("B gives it back", call("control", seconds=0, **me, **B))
    check("nobody has it", given is not None and "control" not in given, given)
    ok("anybody taps again", call("gesture", **tap))

    slow = []
    swipe = threading.Thread(target=lambda: slow.append(call("gesture", kind="swipe", x=w / 2, y=h * .7, to_x=w / 2, to_y=h * .3, duration_ms=9000, **me)))
    swipe.start(); time.sleep(2); began = time.time()
    ok("A takes control in the middle of a swipe", call("control", seconds=5, **me, **A))
    took = time.time() - began
    swipe.join()
    check("the swipe stopped and said why", slow[0][1] and "took control" in slow[0][1], slow)
    check(f"within 5 seconds ({took:.1f})", took < 5, took)
    time.sleep(12)
    ok("control ended by itself", call("gesture", **tap))

    ok("Settings opens", call("apps::launch", bundle_id="com.apple.Preferences", **me)); time.sleep(8)
    ok("picture before the swipe", call("screenshot", include_image=False, **me))
    ok("a swipe", call("gesture", kind="swipe", x=w / 2, y=h * .8, to_x=w / 2, to_y=h * .2, **me)); time.sleep(3)
    ok("picture after it", call("screenshot", include_image=False, **me))
    pictures = [m for m in call("media::list", **me)[0]["media"] if m["kind"] == "screenshot"][:2]
    data = []
    for i, m in enumerate(pictures):
        read = call("media::read", name=m["name"])[0]
        data.append(base64.b64decode(read["data"])); (OUT / f"{'after' if i == 0 else 'before'}.png").write_bytes(data[-1])
    check("touching moved something on this Xcode", data[0] != data[1], "the two pictures are the same")
    ok("it is deleted", call("devices::delete", **me))
finally:
    worker.terminate(); worker.wait(30); engine.terminate(); engine.wait(30)
print("\nworker log, last lines:\n" + "\n".join((OUT / "worker.log").read_text().splitlines()[-25:]))
sys.exit(f"{len(failed)} failed: {failed}" if failed else 0)

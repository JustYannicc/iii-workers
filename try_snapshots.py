"""SnapShots on a real Mac: press the keys over a window, and fetch what comes as a console page would."""
import base64, json, os, pathlib, subprocess, sys, time

III, WORKER, OUT = os.environ["III"], os.environ["WORKER"], pathlib.Path(os.environ["OUT"])
OUT.mkdir(exist_ok=True)
URL = "ws://127.0.0.1:49777"
work = pathlib.Path("work").resolve(); work.mkdir(exist_ok=True)
(work / "config.yaml").write_text("workers:\n  - name: iii-worker-manager\n    config:\n      port: 49777\n")
(work / "seed.yaml").write_text("snapshots: true\nsnapshots_text: true\nsnapshots_never: ['Calculator']\n")
(work / "Shopping.txt").write_text("Bread and butter\n")
failed = []


def call(fn, **payload):
    done = subprocess.run([III, "call", "--engine", URL, "--timeout-ms", "20000", f"computer::snapshots::{fn}",
                           "--json", json.dumps(payload)], capture_output=True, text=True)
    return (None, (done.stderr + done.stdout).strip()) if done.returncode else (json.loads(done.stdout), None)


def check(what, good, more=""):
    print(("ok    " if good else "FAIL  ") + what, "" if good else f"\n      {str(more)[:600]}", flush=True)
    if not good:
        failed.append(what)


def press(*how):
    print(subprocess.run([str(work / "press"), *how], capture_output=True, text=True).stdout.strip(), flush=True)
    time.sleep(5)


def ids():
    return (call("waiting")[0] or {}).get("ids", [])


subprocess.run(["swiftc", "-O", "proof/press.swift", "-o", str(work / "press")], check=True)
logs = [open(OUT / f"{n}.log", "w") for n in ("engine", "worker")]
engine = subprocess.Popen([III, "--no-update-check", "--config", "config.yaml"], cwd=work, stdout=logs[0], stderr=logs[0])
time.sleep(3)
worker = subprocess.Popen([WORKER, "--url", URL, "--config", "seed.yaml"], cwd=work, stdout=logs[1], stderr=logs[1])
try:
    for _ in range(60):
        answer, error = call("waiting")
        if answer: break
        time.sleep(1)
    check("the worker answers, and nothing waits", answer == {"ids": []}, answer or error)
    subprocess.run(["open", "-a", "TextEdit", str(work / "Shopping.txt")], check=True); time.sleep(8)
    subprocess.run(["screencapture", "-x", str(OUT / "screen.png")])
    press("typing")
    check("two capitals are no SnapShot", ids() == [], ids())
    press()
    waiting = ids()
    check("both Shift keys are one", len(waiting) == 1, waiting)
    if waiting:
        shot = call("claim", id=waiting[0], used_ms_ago=5)[0]["snapshot"]
        print({k: v for k, v in shot.items()})
        check("of TextEdit's window", shot["app"] == "TextEdit" and "Shopping" in shot["title"], shot)
        check("with its text", "Bread and butter" in (shot["text"] or ""), shot["text"])
        check("nobody else gets it", call("claim", id=waiting[0])[0] == {"snapshot": None})
        got = b""
        while len(got) < shot["size"]:
            got += base64.b64decode(call("read", id=waiting[0], offset=len(got))[0]["data"])
        (OUT / ("snapshot" + (".jpg" if shot["mime"] == "image/jpeg" else ".png"))).write_bytes(got)
        check("the picture is whole", len(got) == shot["size"])
        check("done forgets it", call("done", id=waiting[0])[0] == {"forgotten": True} and ids() == [])
        check("and it can't be read any more", call("read", id=waiting[0])[1] is not None)
    subprocess.run(["open", "-a", "Calculator"], check=True); time.sleep(5)
    press()
    check("an app on the list gives none", ids() == [], ids())
    subprocess.run(["screencapture", "-x", str(OUT / "after.png")])
finally:
    for p in (worker, engine):
        p.terminate()
        try: p.wait(15)
        except subprocess.TimeoutExpired: p.kill()
print(f"{len(failed)} failed" if failed else "all good"); sys.exit(bool(failed))

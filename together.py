"""The `secrets` and `ide` workers together on a real engine, with a made-up value:
saved for one command, used by it once, and found nowhere else."""
import base64, json, os, pathlib, re, subprocess, sys, time, uuid

ROOTS = [pathlib.Path(p).resolve() for p in sys.argv[1:]]  # data and logs of this run, and its home
VALUE = f"made-up {uuid.uuid4().hex}/+=\"q\" end"
bad = 0


def check(what, good, more=""):
    global bad
    bad += not good
    print(("ok    " if good else "WRONG ") + what, "" if good else str(more)[:600])


def call(fn, data):
    done = subprocess.run(["iii", "call", "--engine", "ws://127.0.0.1:49390", fn, "--json", json.dumps(data)], capture_output=True, text=True, timeout=90)
    out = done.stdout.strip()
    starts = [i for i in (out.find("{"), out.find("["), out.find("null")) if i >= 0]
    try:
        return json.loads(out[min(starts):]) if done.returncode == 0 else {"error": out + done.stderr}
    except ValueError:
        return {"error": out + done.stderr}


def save(command, args, var="TOKEN", value=VALUE, **field):
    token = next(p for root in ROOTS for p in root.rglob("manager.token")).read_text().strip()
    request = uuid.uuid4().hex
    purpose = {"command": command, "args": args, "cwd": "/tmp", "var": var}
    answer = call("secrets::once::set", {"request_id": request, "reader": "ide", "manager_token": token,
                  "fields": [{"name": var, "value": value, "for": purpose, **field}]})
    return request, answer.get("refs", {}).get(var) or answer


def run(command, args, ref, fn="shell::exec", var="TOKEN", **more):
    return call(fn, {"command": command, "args": args, "cwd": "/tmp", "secret_env": {var: ref}, **more})


for _ in range(120):
    if "error" not in call("secrets::status", {}) and "error" not in call("shell::exec", {"command": "true", "args": []}):
        break
    time.sleep(1)

digest = __import__("hashlib").sha256(VALUE.encode()).hexdigest()
show = ["-c", 'printf %s "$TOKEN" | sha256sum | cut -c1-64; echo "plain $TOKEN"; printf %s "$TOKEN" | base64 -w0; echo; ulimit -c']
request, ref = save("sh", show)
check("a value is saved for one command", isinstance(ref, str) and ref.startswith("secret://once."), ref)
other = run("sh", show[:1] + [show[1] + " "], ref)
check("a call that differs by one space doesn't get it", "SECRET_FORBIDDEN" in json.dumps(other), other)
wrong = run("sh", show, ref, var="TOKEN2")
check("nor does another variable", "SECRET_FORBIDDEN" in json.dumps(wrong), wrong)
check("it still waits", call("secrets::once::status", {"request_id": request}).get("state") == "saved")
direct = call("secrets::resolve", {"ref": ref, "for": {"command": "sh", "args": show, "cwd": "/tmp", "var": "TOKEN"}})
check("a caller that isn't the reader is refused", "SECRET_FORBIDDEN" in json.dumps(direct), direct)
result = run("sh", show, ref)
out = result.get("stdout", "")
check("the command gets the exact value", digest in out, result)
check("the output has its name instead", "plain [TOKEN]" in out and VALUE not in out and base64.b64encode(VALUE.encode()).decode() not in out, out)
check("no core dump", out.strip().endswith("0"), out)
again = run("sh", show, ref)
check("a second run doesn't get it", "SECRET_USED" in json.dumps(again), again)

wait = ["-c", "sleep 12"]
_, ref = save("sh", wait)
job = run("sh", wait, ref, fn="shell::exec_bg")
time.sleep(2)
look = ["-c", "cat /proc/[0-9]*/environ 2>/dev/null | tr '\\0' '\\n' | grep -a ^TOKEN= | sort -u"]
seen = call("shell::exec", {"command": "sh", "args": look, "cwd": "/tmp"}).get("stdout", "")
check("another command that prints the running one's environment shows the name", "[TOKEN]" in seen and VALUE not in seen, (job, seen))

name = "made-up-user"
greet = ["-c", 'echo "I am $NAME"; sleep 12']
_, ref = save("sh", greet, var="NAME", value=name, open=True)
run("sh", greet, ref, fn="shell::exec_bg", var="NAME")
time.sleep(2)
seen = call("shell::exec", {"command": "echo", "args": [f"/home/{name}"], "cwd": "/tmp"}).get("stdout", "")
check("an open value stays in another command's output", seen.strip() == f"/home/{name}", seen)
hello = ["-c", 'echo "I am $NAME"']
_, ref = save("sh", hello, var="NAME", value=name, open=True)
own = run("sh", hello, ref, var="NAME")
check("and leaves the command's own", own.get("stdout", "").strip() == "I am [NAME]", own)

request, _ = save("true", [])
call("secrets::once::forget", {"request_id": request})
check("forgotten is forgotten", call("secrets::once::status", {"request_id": request}).get("state") == "forgotten")

time.sleep(14)
needles = [VALUE.encode(), json.dumps(VALUE)[1:-1].encode(), re.sub(rb"=+$", b"", base64.b64encode(VALUE.encode()))[:-2], VALUE.encode().hex().encode()]
hits = [str(p) for root in ROOTS for p in root.rglob("*") if p.is_file() and not p.is_symlink() and any(n in p.read_bytes() for n in needles)]
check("the value is in no file: data, traces, logs at the finest level", not hits, hits)
spans = json.dumps(call("engine::traces::spans", {"limit": 500}))
check("nor in the traces' answer", "made-up " not in spans or VALUE not in spans)
sys.exit(1 if bad else 0)

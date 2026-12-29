python3 -IBS - "$ENGINE_ID" <<'PY'
import json, subprocess, sys
def call(function, data):
    return json.loads(subprocess.check_output([
        "docker", "exec", sys.argv[1], "iii", "--no-update-check", "call",
        function, "--json", json.dumps(data), "--engine", "ws://127.0.0.1:39869",
        "--no-follow"], stderr=subprocess.DEVNULL, timeout=15))
def read():
    entry = call("configuration::get", {"id": "gateway", "raw": True})
    if entry["id"] != "gateway":
        raise SystemExit("Wrong configuration entry")
    return entry["value"]
value = read()
if value["instances"] != [] or value["caps"] != [] or value["listen"] != "127.0.0.1:8317":
    raise SystemExit("Review the existing Gateway entry")
value["listen"] = "0.0.0.0:8317"
call("configuration::set", {"id": "gateway", "value": value, "flush": True})
if read() != value:
    raise SystemExit("Gateway setting not confirmed")
PY

"""Start the built engine with its reports going to a stand-in on this machine,
and compare what arrived with what `iii-telemetry::sent` answers."""
import http.server, json, os, pathlib, subprocess, sys, tempfile, threading, time

III = os.path.abspath(sys.argv[1])
CI = ["CI", "GITHUB_ACTIONS", "III_TELEMETRY_ENABLED", "III_TELEMETRY_DEV"]
got = []

class StandIn(http.server.BaseHTTPRequestHandler):
    def do_POST(self):
        got.append(json.loads(self.rfile.read(int(self.headers["content-length"]))))
        self.send_response(200); self.end_headers()
    def log_message(self, *a): pass

server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), StandIn)
threading.Thread(target=server.serve_forever, daemon=True).start()
HOST = f"http://127.0.0.1:{server.server_port}"

def run(extra, seconds):
    folder = pathlib.Path(tempfile.mkdtemp())
    (folder / "config.yaml").write_text(
        "workers:\n  - name: configuration\n    config:\n      adapter:\n        name: fs\n        config:\n          directory: ./config\n")
    env = {k: v for k, v in os.environ.items() if k not in CI}
    env |= {"HOME": str(folder), "POSTHOG_HOST": HOST, "III_PROJECT_ROOT": str(folder)} | extra
    log = open(folder / "log", "w")
    engine = subprocess.Popen([III, "--config", "config.yaml"], cwd=folder, env=env, stdout=log, stderr=log)
    try:
        time.sleep(seconds)
        assert engine.poll() is None, (folder / "log").read_text()
        out = subprocess.run([III, "call", "iii-telemetry::sent"], cwd=folder, env=env, capture_output=True, text=True, timeout=60)
        assert out.returncode == 0, out.stderr + (folder / "log").read_text()
        return json.loads(out.stdout)
    finally:
        engine.terminate(); engine.wait(30)

off = run({"III_TELEMETRY_ENABLED": "false"}, 10)
print("OFF", json.dumps(off)); assert off == {"enabled": False, "events": []}
assert got == [], got

answer = run({}, 135)   # the first heartbeat goes out after 120 seconds
arrived = [e for post in got for e in post["batch"] if e["event"] != "engine_stopped"]
print("ARRIVED", json.dumps(arrived, indent=1)); print("ANSWER", json.dumps(answer, indent=1))
assert answer["enabled"] is True
assert {"first_run", "heartbeat"} <= {e["event"] for e in arrived}
shown = [(e["event"], e["timestamp"], e["uuid"], e["properties"], e["accepted_by"]) for e in reversed(answer["events"])]
assert shown == [(e["event"], e["timestamp"], e["uuid"], e["properties"], HOST) for e in arrived]
print("SAME", len(shown), "events")



def refused(extra):
    """The two ways the docs or a reader would try to turn it off in the config."""
    before = len(got)
    folder = pathlib.Path(tempfile.mkdtemp())
    (folder / "config.yaml").write_text(extra)
    env = {k: v for k, v in os.environ.items() if k not in CI}
    env |= {"HOME": str(folder), "POSTHOG_HOST": HOST, "III_PROJECT_ROOT": str(folder)}
    out = subprocess.run([III, "--config", "config.yaml"], cwd=folder, env=env, capture_output=True, text=True, timeout=60)
    assert out.returncode != 0 and len(got) == before
    print("REFUSED", out.returncode, (out.stdout + out.stderr).strip()[-400:])


refused("telemetry:\n  enabled: false\nworkers: []\n")
refused("workers:\n  - name: iii-telemetry\n    config:\n      enabled: false\n")

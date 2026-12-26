"""How fast the worker alone moves to the second exit, apart from the pool, whose own limits end it first.

The lab archive's engine image with a copy of the joined node, started the way the guide starts its setup container.
"""
import json
import os
import shutil
import subprocess
import time

from lab import run

NAME = "pool-vault-setup"
# What a site could write into tailscale.yaml. The first is the guide's own.
SETTINGS = {
    "as in the guide": {},
    "probe every 10 s": {"probe_seconds: 60": "probe_seconds: 10"},
    "probe every 10 s, back after 1 minute": {"probe_seconds: 60": "probe_seconds: 10",
                                              "switch_back_minutes: 10": "switch_back_minutes: 1"},
    "no probe": {"probe_seconds: 60": "probe_seconds: 0"},
    "probe every 5 s, one failure": {"probe_seconds: 60": "probe_seconds: 5", "probe_failures: 2": "probe_failures: 1"},
    "read every second": {"egress:\n": "egress:\n  check_seconds: 1\n"},
}


class Bench:
    def __init__(self, machine, pool, sections, probe):
        self.machine, self.pool, self.sections, self.probe = machine, pool, sections, probe
        self.engine = machine.work / "bench-engine"

    def start(self, settings):
        shutil.rmtree(self.engine, ignore_errors=True)
        subprocess.run(["cp", "-a", self.pool.host / "engine", self.engine], check=True)
        text = (self.engine / "tailscale.yaml").read_text()
        for old, new in SETTINGS[settings].items():
            assert text.count(old) == 1, old
            text = text.replace(old, new)
        (self.engine / "tailscale.yaml").write_text(text)
        (self.engine / "bootstrap").write_text("none\n")
        script = (self.sections / "vault-setup.sh").read_text()
        for old, new in (
                ("source=$SETUP/tailscale.yaml", "source=$ENGINE/tailscale.yaml"),
                ('--tmpfs "/opt/pool/project/data:$SCRATCH"',
                 '--mount "type=bind,source=$ENGINE/data,target=/opt/pool/project/data"'),
                ('--tmpfs "/run/pool/state:$SCRATCH"',
                 '--mount "type=bind,source=$ENGINE/state,target=/run/pool/state"')):
            assert script.count(old) == 1, old
            script = script.replace(old, new)
        subprocess.run(["bash", "-euo", "pipefail", "-c", script], check=True, cwd=self.pool.release,
                       env={**os.environ, "ENGINE": str(self.engine), "RELEASE": str(self.pool.release)},
                       capture_output=True)

    def stop(self):
        run("docker", "rm", "--force", NAME, check=False)

    def status(self, function="tailscale::egress::status", **more):
        try:
            done = subprocess.run(["docker", "exec", NAME, "iii", "--no-update-check", "call", function, "--json",
                                   json.dumps({"route": "office", **more}), "--engine", "ws://127.0.0.1:39869",
                                   "--no-follow"], capture_output=True, text=True, timeout=30)
            return json.loads(done.stdout) if done.returncode == 0 else {}
        except (subprocess.TimeoutExpired, ValueError):
            return {}

    def opened(self):
        try:
            return subprocess.run(["docker", "exec", NAME, "python3", "-c", self.probe], capture_output=True, text=True,
                                  timeout=12).stdout.strip() == "opened"
        except subprocess.TimeoutExpired:
            return False

    def settle(self, seconds=90):
        """Up through the first exit, and stays so for a moment."""
        end, since, chosen = time.monotonic() + seconds, None, False
        while time.monotonic() < end:
            state = self.status()
            if state and not chosen:
                # The node remembers the exit it used last. Choose the first, then leave it to its own rules.
                use = "tailscale::egress::use"
                if self.status(use, exit_node="office-primary", hold_minutes=5):
                    until_used = time.monotonic() + 30
                    while time.monotonic() < until_used and not (
                            (state := self.status()).get("up") and state["exit_node"]["name"] == "office-primary"):
                        time.sleep(0.5)
                    chosen = bool(self.status(use, exit_node=None))
                continue
            good = state.get("up") and state["exit_node"]["name"] == "office-primary"
            since = (since or time.monotonic()) if good else None
            if since and time.monotonic() - since > 5 and self.opened():
                return
            time.sleep(0.5)
        raise TimeoutError("The route never settled on the first exit")

    def follow(self, start, seconds, until_second=True):
        """Each change of the route's state after a moment, and what the control server believed."""
        steps, last, moved = [], None, None
        control = self.machine.control
        while time.time() < start + seconds:
            state = self.status()
            online = next((node.get("online", False) for node in control.nodes()
                           if node.get("given_name") == "office-primary"), None)
            node = state.get("exit_node") or {}
            now = (state.get("up"), node.get("name"), state.get("cause"), state.get("reason"), online)
            if now != last:
                last = now
                steps.append({"after": round(time.time() - start, 1), "up": now[0], "exit": now[1], "cause": now[2],
                              "reason": now[3], "control_says_first_is_online": now[4]})
            if state.get("up") and node.get("name") == "office-backup" and self.opened():
                moved = moved or round(time.time() - start, 1)
                if until_second:
                    break
            time.sleep(0.3)
        return {"through_the_second_exit_after": moved, "steps": steps}

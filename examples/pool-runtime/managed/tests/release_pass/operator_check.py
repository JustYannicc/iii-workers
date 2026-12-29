"""Verify the documented commands and run isolated real clients with synthetic member sign-in."""
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import time

import database
import gateway
import inside
import inside_calls
import member_client
import observe

from cases import case

HERE = Path(__file__).resolve().parent


def health(task, release, token):
    end = time.monotonic() + 95
    while time.monotonic() < end:
        result = subprocess.run(["python3", "-IBS", "managed/signals.py", "--writer-health", task / "pools-health"],
                                cwd=release, capture_output=True, timeout=10, check=True)
        value = json.loads(result.stdout)
        assert value["generation"] == token and value["status"] == "fresh_snapshot"
        row = value["teamAvailability"]
        if value["inventoryEvidence"]["state"] == "available" and row["verdict"] == "Team account observed":
            assert row["reason"] == "candidate" and row["ageMs"] >= 0
            shape = value["usageShape"]
            if "codex" not in shape["checked"]:
                time.sleep(5)
                continue
            assert shape["checked"] == ["codex"] and shape["codes"] == []
            assert isinstance(shape["counts"], dict)
            print("usageShape checked Codex with no active warnings. Claude inventory absent.")
            print("Installed writer-health fresh, inventory available, Team account observed, candidate")
            return
        time.sleep(5)
    raise TimeoutError("No verified candidate reading")


def run_client(host, name, key):
    with tempfile.TemporaryDirectory() as directory:
        home = Path(directory)
        binary = home / name
        shutil.copyfile(HERE / name, binary)
        binary.chmod(0o555)
        script = home / "isolated_client.py"
        shutil.copyfile(HERE / script.name, script)
        script.chmod(0o444)
        bridge = home / "gateway.sock"
        state = host / "engine/state"
        (state / "serve-turns").touch(exist_ok=True)
        turns = state / "turns"
        before = turns.stat().st_size if turns.exists() else 0
        with subprocess.Popen(["socat", f"UNIX-LISTEN:{bridge},fork,mode=0600", "TCP:127.0.0.1:18317"],
                              stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL) as relay:
            try:
                deadline = time.monotonic() + 5
                while not bridge.is_socket():
                    assert relay.poll() is None and time.monotonic() < deadline
                    time.sleep(0.05)
                os.chown(bridge, 65534, 65534)
                os.chown(home, 65534, 65534)
                result = subprocess.run(["unshare", "--net", "--pid", "--mount-proc", "--fork", "--kill-child",
                                         "/usr/bin/python3", "-IBS", script, name],
                                        cwd=home, input=key.encode("ascii"), capture_output=True,
                                        env={"PATH": os.defpath + ":/usr/sbin"}, timeout=95)
            finally:
                relay.terminate()
        count = (turns.stat().st_size if turns.exists() else 0) - before
        print(name, "isolated client status", result.returncode, "synthetic dispatches", count)
        if result.returncode:
            print("Client diagnosis", {10: "client refused", 11: "unexpected reply",
                  12: "timed out", 13: "permission", 14: "unknown model", 15: "authentication",
                  16: "HTTP 400", 17: "HTTP 403", 18: "HTTP 503", 19: "configuration"}.get(
                      result.returncode, "launcher failure"))
        trace = home / "connect.log"
        if not trace.is_file() or trace.is_symlink():
            for needle, stage in ((b"unshare:", "namespace"), (b"Permission denied", "permissions"),
                                  (b"FileNotFoundError", "executable"), (b"AssertionError", "isolation or listener"),
                                  (b"CalledProcessError", "network setup")):
                if needle in result.stderr:
                    print(name, "launcher failed at", stage)
                    break
            raise AssertionError("Missing client connection trace")
        calls = [row for row in trace.read_text(errors="replace").splitlines() if "sa_family=AF_INET" in row]
        local = sum('inet_addr("127.0.0.1")' in row or '"::1"' in row for row in calls)
        print(name, "loopback connects", local, "other attempts in isolated namespace", len(calls) - local)
        assert result.returncode == 0 and local > 0 and count == 1 and result.stdout.strip() == b"ab"


def exercise(host, tasks, candidate, previous, cluster, supervise, wait_ready):
    task = tasks / "operator"
    failures = []
    with supervise(host, candidate.directory, task, "--sampling-inputs", supervised_front=True,
                   previous=previous) as (child, log):
        project, token = wait_ready(child, task, log, supervised_front=True)
        inside.private_only(project, child, token)
        with gateway.observe_case(failures, "operator writer health"):
            at = gateway.sample(candidate.directory, task, (task / "ready").stat().st_mtime_ns // 1_000_000)
            database.check_routes(task, at)
            health(task, candidate.directory, token)
        for name in ("codex", "claude"):
            with gateway.observe_case(failures, name):
                run_client(host, name, inside_calls.signed_in_key(host))
        with case(failures, "the members' built package"):
            member_client.exercise(host)
    assert not observe.containers(project)
    assert not failures

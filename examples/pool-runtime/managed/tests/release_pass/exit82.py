"""The database stands still until the writer ends itself with 82. Does the pool replace itself, or does it wait for a person?

The step "writer exit 82" of the job `supervised`, twenty times on one machine: ten rounds of the candidate and ten of the release before,
in turns, each with a pool of its own on the same database. A pool that waits for a person gets the guide's steps, and the next round
begins with a fresh one. Nothing here judges the pool. It says for each round when the pool closed, when the grace ended, when the writer
ended, which containers ended when and how, and whether it was replaced or blocked, and why. Red only if a round could not be measured.
"""
from collections import Counter
import json
import os
from pathlib import Path
import re
import signal
import subprocess
import sys
import threading
import time

import database
import first_start
import fixtures
import inside
import inside_calls
import observe
import replacements
import routes
import sampling
from cases import clean, frames, open_front, wait_ready

ROUNDS = ("candidate", "earlier", "earlier", "candidate") * 5
# As long as the pool may take for its replacement, and a little more. A blocked one says so much earlier.
WAIT = 150
SERVICE = "com.docker.compose.service"


class Ends:
    """What Docker says of each container that is told to stop, is killed or ends: (seconds since the epoch, service, what, exit code)."""

    def __init__(self):
        self.rows = []
        self.child = subprocess.Popen(["docker", "events", "--format", "{{json .}}", "--filter", "type=container", "--filter", "event=die",
                                       "--filter", "event=kill", "--filter", "event=stop"], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True)
        threading.Thread(target=self.read, daemon=True).start()

    def read(self):
        for line in self.child.stdout:
            try:
                row = json.loads(line)
                words = row["Actor"]["Attributes"]
                self.rows.append((row["timeNano"] / 1e9, words.get(SERVICE, "another"), row["Action"], words.get("exitCode") or words.get("signal") or ""))
            except (ValueError, KeyError, TypeError):
                pass

    def finish(self):
        self.child.kill()
        self.child.wait(timeout=20)


def history(release):
    """The host's own history: fixed words and times only."""
    result = subprocess.run([sys.executable, "-IBS", "managed/signals.py", "--operator-state", "/var/lib/managed-pool/operator"], cwd=release,
                            capture_output=True, timeout=15, check=False)
    return json.loads(result.stdout).get("history") or []


def told(rows, since):
    """What of the history says how a pool ended: (second, state, cause, service, exit code). Stages of a start are left out. Pure."""
    return [(round(row["at"] / 1000 - since, 1), row["state"], row["cause"], row.get("service") or "", row.get("exitCode", ""))
            for row in rows if row["at"] / 1000 >= since and row["state"] != "stage"]


def summed(rows, end):
    """One round's figures from `told` and how it ended. Pure."""
    first = lambda *causes: next((row[0] for row in rows if row[2] in causes), None)
    return {"end": end, "closed": next((row[0] for row in rows if row[1] == "failure"), None), "grace ended": first("database_grace_expired", "readiness_grace_expired"),
            "writer's end told": next((row[0] for row in rows if row[1] == "writer_exit"), None),
            "blocked because": next((row[2] for row in rows if row[1] == "restart_blocked"), None),
            "stop not verified for": [row[3] for row in rows if row[2] == "stop_unverified"],
            "serves again": next((row[0] for row in rows if row[1] == "restart_recovered"), None)}


def load():
    """How busy the machine is: tasks that want a processor, on average in the last minute, and seconds of waiting so far."""
    waited = {name: int(re.search(r"some .* total=(\d+)", Path(f"/proc/pressure/{name}").read_text())[1]) / 1e6 for name in ("cpu", "io")}
    return os.getloadavg()[0], waited


def one(host, tasks, cluster, number, who, release):
    task, ends, log = tasks / f"round-{number}-{who}", Ends(), host / f"round-{number}-{who}.log"
    # As `supervise` of the release's own check starts it. That one asks how the launcher ended, which is the question here.
    line = [sys.executable, "-IBSu", "managed/installed.py", "start", "--engine", host / "engine", "--limits", host / "limits.json", "--inputs",
            host / "inputs", "--task", task, "--pool", "proof", "--origin", "https://console.example.org", "--sampling-inputs", "--profile", "supervised-front"]
    with log.open("xb") as output:
        child = subprocess.Popen(line, cwd=release, stdout=output, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL)
    try:
        project, token = wait_ready(child, task, log)
        open_front(project, child, token)
        assert inside.wait_front(child, token)["available"]
        inside_calls.exercise(host, cluster)
        writer, sequence = observe.processes(project)["pools"]["Id"], json.loads(first_start.CONTROL.read_bytes())["runSequence"]
        # The writer confirms its lease every five seconds. Begin somewhere else in that time in each round.
        time.sleep(number % 5)
        before, since = load(), time.time()
        with replacements.pause_database(cluster):
            code = subprocess.run(["docker", "wait", writer], capture_output=True, text=True, timeout=60, check=False).stdout.strip()
            wrote = time.time()
        back, end = time.time(), "neither in time"
        while time.time() < since + WAIT:
            control = json.loads(first_start.CONTROL.read_bytes())
            ready = task.with_name(f"{task.name}.restart-1") / "ready"
            if control["state"] == "blocked":
                # The launcher writes its last words and ends.
                child.wait(timeout=120)
                end = "BLOCKED, waits for a person"
                break
            if control["runSequence"] == sequence and control["launchOrdinal"] == 1 and ready.is_file() and ready.read_text().strip():
                end = "replaced itself"
                time.sleep(6)
                break
            if child.poll() is not None:
                end = f"ended with {child.returncode}, record {control['state']}"
                break
            time.sleep(.25)
        after, rows = load(), told(history(release), since)
        seen = {**summed(rows, end), "writer ended with": code, "writer ended": round(wrote - since, 1), "database back": round(back - since, 1),
                "machine: tasks, waited for cpu and disk, s": (round(after[0], 1), *(round(after[1][name] - before[1][name], 1) for name in ("cpu", "io")))}
        print(f"ROUND {number} | {who} | {json.dumps(seen)}", flush=True)
        for row in rows:
            print("    history", *row, flush=True)
        for at, name, what, word in ends.rows:
            if at >= since and what != "another":
                print("    docker", round(at - since, 2), name, what, word, flush=True)
        for text in log.read_text("utf-8", "replace").splitlines():
            if re.match(r"(Admission is|Managed task (failed|did)|Managed host|Pools watchdog|Managed service exit|Stopping)", text):
                print("    terminal", text[:200], flush=True)
        return seen
    finally:
        ends.finish()
        if child.poll() is None:
            child.send_signal(signal.SIGTERM)
        child.wait(timeout=300)
        clean(release)


def exercise(work, host, tasks, install, node_trust, supervise, _wait):
    ca = work / "ca"
    node_trust(host, ca)
    first, second = json.loads((work / "approved.json").read_bytes())
    releases = {"earlier": install(work, host, first, 1, 1), "candidate": install(work, host, second, 2, 2)}
    old, images = releases["earlier"].directory, releases["earlier"].images
    (host / "limits.json").write_text(json.dumps({name: {"cpus": 2, "memoryMiB": 2048} for name in images}))
    found, lost = {name: [] for name in releases}, []
    with database.provision(host, old, ca) as (dsn, cluster), routes.issuer(host, ca, dsn) as check:
        fixtures.prepare(host, ca)
        task = tasks / "initial"
        with supervise(host, old, task, "--snapshot-only") as (child, log):
            project, _ = wait_ready(child, task, log)
            writer = observe.verify(project, images, task, 1, host / "engine", False)
            sampling.bootstrap(host, old, project, task, writer)
            check(project, images, directory_only=True)
        for number, who in enumerate(ROUNDS, 1):
            try:
                found[who].append(one(host, tasks, cluster, number, who, releases[who].directory))
            except Exception as error:  # noqa: BLE001 - told, and the next round begins anew
                print(f"ROUND {number} | {who} | NOT MEASURED", flush=True)
                frames(error)
                lost.append(number)
    for who, rows in found.items():
        print(f"RESULT | {who} | rounds {len(rows)} |", json.dumps(Counter(row["end"] for row in rows)), "| blocked because",
              json.dumps(Counter(row["blocked because"] for row in rows if row["blocked because"])), "| stop not verified for",
              json.dumps(Counter(name for row in rows for name in row["stop not verified for"])), "| exit codes", json.dumps(Counter(row["writer ended with"] for row in rows)), flush=True)
    print("Rounds that could not be measured:", lost or "none")
    assert not lost, "Not every round could be measured"

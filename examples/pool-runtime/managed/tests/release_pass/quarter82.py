"""The database stands still across a full quarter hour until the writer ends itself with 82. Does the pool replace itself, or does it wait?

One release on one machine, the other release in the job beside it. At each quarter hour a pool of its own: one answered request, then the
database stands still from 15.2 s before the quarter hour, so that the writer ends 5 to 10 s after it. Ledger has its regular work at exactly
the quarter hour. Nothing here judges the pool. Beside the end of each round it says when each container was told to stop and ended, what Ledger
itself printed, how many connections it held, and what the database's own sessions were doing. Names of states and numbers only.
A round counts only if the pause crossed the quarter hour and the writer ended 5 to 10 s after it. Red only if fewer than four count.
"""
from collections import Counter
import json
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
from exit82 import WAIT, Ends, history, load, summed, told

QUARTER = 900
# Seconds before the quarter hour: the pool is started, the request is sent, the database stops.
START, ASK, PAUSE = 130, 26, 15.2
ROUNDS, TRIES, ENOUGH = 5, 7, 4
WORD = re.compile(r"[A-Za-z][A-Za-z0-9_:.@-]{0,50}|\d{4}-\d\d-\d\dT[\d:.]+Z")


def quarter(now):
    """The next full quarter hour for which a pool can still be started in time. Pure."""
    return (int(now + START) // QUARTER + 1) * QUARTER


def counts(since, ended, at):
    """Whether the pause crossed the quarter hour `at` and the writer ended 5 to 10 s after it. Pure."""
    return since < at and ended is not None and 5 <= ended - at <= 10


def plain(value):
    """A record without anything that isn't a number, a fixed word or a time. Pure."""
    if isinstance(value, dict):
        return {key: plain(item) for key, item in value.items() if WORD.fullmatch(key)}
    if isinstance(value, list):
        return [plain(item) for item in value[:10]]
    return value if value is None or isinstance(value, (bool, int, float)) or isinstance(value, str) and WORD.fullmatch(value) else "(text)"


def said(line):
    """One line of a container. Pure."""
    try:
        value = json.loads(line)
    except ValueError:
        return f"(a line of {len(line)} characters that is no record)"
    return json.dumps(plain(value))[:900]


def held(rows, inodes):
    """Connections of one process by the other side's port, and how each stands: 01 is open, 02 asks to be let in. Pure."""
    found = Counter()
    for row in rows:
        part = row.split()
        if len(part) > 9 and part[9] in inodes and part[3] != "0A":
            found[f"port {int(part[2].rsplit(':', 1)[1], 16)} state {part[3]}"] += 1
    return dict(found)


class Ledger:
    """What Ledger prints and which connections it holds, from now on. Whatever can't be read is left out and fails nothing."""

    def __init__(self, ident):
        self.lines, self.links, self.done = [], [], threading.Event()
        self.pid = int(subprocess.run(["docker", "inspect", "-f", "{{.State.Pid}}", ident], capture_output=True, text=True, timeout=20, check=True).stdout)
        self.child = subprocess.Popen(["docker", "attach", "--no-stdin", "--sig-proxy=false", ident], stdin=subprocess.DEVNULL,
                                      stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
        for work in (self.read, self.watch):
            threading.Thread(target=work, daemon=True).start()

    def read(self):
        for line in self.child.stdout:
            self.lines.append((time.time(), line.decode("utf-8", "replace").strip()))

    def sockets(self):
        below = Path(f"/proc/{self.pid}/task/{self.pid}/children").read_text().split()
        inodes = set()
        for pid in (str(self.pid), *below):
            for entry in Path(f"/proc/{pid}/fd").iterdir():
                try:
                    inodes.update(re.findall(r"socket:\[(\d+)\]", str(entry.readlink())))
                except OSError:
                    pass
        return held([row for name in ("tcp", "tcp6") for row in Path(f"/proc/{self.pid}/net/{name}").read_text().splitlines()[1:]], inodes)

    def watch(self):
        last = None
        while not self.done.wait(.25):
            try:
                now = self.sockets()
            except OSError:
                now = "gone, or not readable"
            if now != last:
                self.links.append((time.time(), now))
                last = now

    def finish(self):
        self.done.set()
        if self.child.poll() is None:
            self.child.kill()
        self.child.wait(timeout=20)


def sessions(cluster):
    """What the sessions of the standing database were doing when it stopped, by role: PostgreSQL's own words for it."""
    master, found = (cluster.data / "postmaster.pid").read_text().splitlines()[0], Counter()
    for pid in Path(f"/proc/{master}/task/{master}/children").read_text().split():
        try:
            title = Path(f"/proc/{pid}/cmdline").read_bytes().split(b"\0")[0].decode("utf-8", "replace")
        except OSError:
            continue
        who = re.fullmatch(r"postgres: (?:\S+: )?(\w+) \w+ \S+ ([A-Za-z ]{1,40})\s*", title)
        if who:
            found[f"{who[1]}: {who[2].strip()}"] += 1
    return dict(found)


def until(moment):
    time.sleep(max(0, moment - time.time()))


def one(host, tasks, cluster, number, who, release, at, found):
    task, ends, log = tasks / f"quarter-{number}", Ends(), host / f"quarter-{number}.log"
    line = [sys.executable, "-IBSu", "managed/installed.py", "start", "--engine", host / "engine", "--limits", host / "limits.json", "--inputs",
            host / "inputs", "--task", task, "--pool", "proof", "--origin", "https://console.example.org", "--sampling-inputs", "--profile", "supervised-front"]
    with log.open("xb") as output:
        child = subprocess.Popen(line, cwd=release, stdout=output, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL)
    ledger = None
    try:
        project, token = wait_ready(child, task, log)
        open_front(project, child, token)
        assert inside.wait_front(child, token)["available"]
        members, sequence = observe.processes(project), json.loads(first_start.CONTROL.read_bytes())["runSequence"]
        writer = members["pools"]["Id"]
        ledger = Ledger(members["ledger"]["Id"])
        until(at - ASK)
        inside_calls.exercise(host, cluster)
        assert time.time() < at - PAUSE, "The request took too long, the pause would begin too late"
        until(at - PAUSE)
        before, since = load(), time.time()
        with replacements.pause_database(cluster):
            doing = sessions(cluster)
            code = subprocess.run(["docker", "wait", writer], capture_output=True, text=True, timeout=60, check=False).stdout.strip()
            wrote = time.time()
        back, end = time.time(), "neither in time"
        while time.time() < since + WAIT:
            control = json.loads(first_start.CONTROL.read_bytes())
            ready = task.with_name(f"{task.name}.restart-1") / "ready"
            if control["state"] == "blocked":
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
        # Seconds from the quarter hour, as everywhere in this round.
        after, rows = load(), [(round(row[0] + since - at, 1), *row[1:]) for row in told(history(release), since)]
        died = next((when for when, name, what, _ in ends.rows if name == "pools" and what == "die" and when >= since), wrote)
        ledger_rows = {what: (round(when - at, 2), word) for when, name, what, word in reversed(ends.rows) if name == "ledger" and when >= since}
        seen = {"counts": counts(since, died, at), **summed(rows, end), "writer ended with": code, "pause began": round(since - at, 1),
                "writer ended": round(died - at, 2), "database back": round(back - at, 1), "Ledger told to stop, signal": ledger_rows.get("kill"), "Ledger ended, exit code": ledger_rows.get("die"),
                "machine: tasks, waited for cpu and disk, s": (round(after[0], 1), *(round(after[1][name] - before[1][name], 1) for name in ("cpu", "io")))}
        print(f"ROUND {number} | {who} | quarter hour {time.strftime('%H:%M', time.gmtime(at))} UTC, seconds count from it | {json.dumps(seen)}", flush=True)
        # Here, so that a clean-up that fails takes no measured round away.
        found.append(seen)
        print("    sessions of the standing database:", json.dumps(doing), flush=True)
        for row in rows:
            print("    history", *row, flush=True)
        for when, name, what, word in ends.rows:
            if when >= since and what != "another" and name != "another":
                print("    docker", round(when - at, 2), name, what, word, flush=True)
        for when, links in ledger.links:
            if when >= since - 2 or (when, links) == ledger.links[0]:
                print("    Ledger's connections", round(when - at, 2), json.dumps(links), flush=True)
        for when, text in ledger.lines:
            if text and when >= since - 2:
                print("    Ledger says", round(when - at, 2), said(text), flush=True)
        for text in log.read_text("utf-8", "replace").splitlines():
            if re.match(r"(Admission is|Managed task (failed|did)|Managed host|Pools watchdog|Managed service exit|Stopping)", text):
                print("    terminal", text[:200], flush=True)
    finally:
        ends.finish()
        if ledger:
            ledger.finish()
        if child.poll() is None:
            child.send_signal(signal.SIGTERM)
        child.wait(timeout=300)
        clean(release)


def exercise(work, host, tasks, install, node_trust, supervise, who):
    ca = work / "ca"
    node_trust(host, ca)
    first, second = json.loads((work / "approved.json").read_bytes())
    releases = {"earlier": install(work, host, first, 1, 1), "candidate": install(work, host, second, 2, 2)}
    old, images = releases["earlier"].directory, releases["earlier"].images
    (host / "limits.json").write_text(json.dumps({name: {"cpus": 2, "memoryMiB": 2048} for name in images}))
    found, lost = [], []
    with database.provision(host, old, ca) as (dsn, cluster), routes.issuer(host, ca, dsn) as check:
        fixtures.prepare(host, ca)
        task = tasks / "initial"
        with supervise(host, old, task, "--snapshot-only") as (child, log):
            project, _ = wait_ready(child, task, log)
            writer = observe.verify(project, images, task, 1, host / "engine", False)
            sampling.bootstrap(host, old, project, task, writer)
            check(project, images, directory_only=True)
        for number in range(1, TRIES + 1):
            if sum(row["counts"] for row in found) >= ROUNDS:
                break
            at = quarter(time.time())
            until(at - START)
            had = len(found)
            try:
                one(host, tasks, cluster, number, who, releases[who].directory, at, found)
            except Exception as error:  # noqa: BLE001 - told, and the next quarter hour begins anew
                print(f"ROUND {number} | {who} | {'MEASURED, but the clean-up failed' if len(found) > had else 'NOT MEASURED'}", flush=True)
                frames(error)
                lost.append(number)
    good = [row for row in found if row["counts"]]
    print(f"RESULT | {who} | rounds that count {len(good)} |", json.dumps(Counter(row["end"] for row in good)), "| blocked because",
          json.dumps(Counter(row["blocked because"] for row in good if row["blocked because"])), "| stop not verified for",
          json.dumps(Counter(name for row in good for name in row["stop not verified for"])), "| exit codes", json.dumps(Counter(row["writer ended with"] for row in good)), flush=True)
    print("Rounds that don't count:", len(found) - len(good), "| not measured or not cleaned up:", lost or "none", flush=True)
    assert len(good) >= ENOUGH, "Too few rounds count"

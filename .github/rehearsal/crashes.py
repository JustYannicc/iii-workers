"""Every helper of the engine and every container of the pool dies once, just when the supervisor looks."""
from contextlib import contextmanager
import json
import os
from pathlib import Path
import re
import signal
import subprocess
import threading
import time

import host_observer
import observe
from build import run
from cases import case, clean, finish
from outages import Site, answer, control, until

STOCK = ("secrets", "state", "cron")
CONTAINERS = ("proxy", "access", "ledger", "watch", "gateway", "pools", "engine")
# Longer than the supervisor's grace of 20 seconds with its last look.
SETTLE, LONGEST, TIMES = 45, 300, 3
# The engine starts a worker again five times and forgets that once it has held for a minute.
APART = 65
FRONT = Path("/var/lib/managed-pool/operator/front.json")
PERSON, ALONE = "a person has to come", "the pool runs on without Gateway, a person has to come"


def gateway_gone():
    """Gateway's supervisor has given it up for this run."""
    try:
        return json.loads(FRONT.read_bytes())["history"][-1]["phase"] in ("retired", "blocked")
    except (OSError, ValueError, KeyError, IndexError):
        return False


def helpers(engine, proc=Path("/proc")):
    """The engine's own workers by name. Its compose starts each as a process and starts it again when it dies."""
    found = {}
    for line in run("docker", "top", engine, "-eo", "pid,comm").splitlines()[1:]:
        pid = int(line.split()[0])
        try:
            name = Path(os.readlink(proc / str(pid) / "exe")).name
            if name not in STOCK:
                # Each worker is started in its own folder. The stand-in for Tailscale runs another one's file.
                words = [os.fsencode(os.readlink(proc / str(pid) / "cwd")), *(proc / str(pid) / "cmdline").read_bytes().split(b"\0")]
                named = [match[1].decode() for word in words if (match := re.search(rb"(?:^|/)workers/([a-z-]+)(?:/|$)", word))]
                name = named[0] if named else None
        except OSError:
            continue
        if name:
            # A shell in front of a worker has the lower number and the same words. The worker itself is the last one.
            found[name] = max(pid, found.get(name, 0))
    return found


class Looks:
    """The supervisor's questions to the engine. Docker reports each such command at once.

    Gateway's own supervisor asks for the same list. What is asked next tells the two apart.
    """

    KINDS = (("engine::workers::list", "list"), ("prefix=watch::", "supervisor"), ("prefix=gateway::", "Gateway"))

    def __init__(self, engine):
        self.process = subprocess.Popen(["docker", "events", "--filter", "type=container", "--filter", "container=" + engine,
                                         "--format", "{{json .}}"], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True)
        self.seen, self.changed = [], threading.Condition()
        threading.Thread(target=self.follow, daemon=True).start()

    def follow(self):
        for line in self.process.stdout:
            action = json.loads(line).get("Action", "")
            kind = next((kind for text, kind in self.KINDS if text in action), None) if action.startswith("exec_start") else None
            if kind:
                with self.changed:
                    self.seen.append((time.monotonic(), kind))
                    self.changed.notify_all()

    def wait(self, kind):
        """Return in the moment this question is asked the next time."""
        with self.changed:
            old = len(self.seen)
            assert self.changed.wait_for(lambda: kind in [found for _, found in self.seen[old:]], timeout=30), \
                "The supervisor did not look for 30 seconds"

    def whose(self, at):
        """Who asked for the list that was hit. After a list without a worker the supervisor asks nothing more."""
        after = next((kind for seen, kind in self.seen if seen > at and kind != "list"), None)
        when = next((seen for seen, kind in self.seen if seen > at and kind != "list"), at)
        return "Gateway" if after == "Gateway" and when - at < 1.5 else "supervisor"

    def close(self):
        self.process.kill()
        self.process.wait(timeout=10)


@contextmanager
def any_end(site, name, ends):
    """A pool that may end by itself, but only if the last row says so."""
    seen = {}
    try:
        with site.pool(name, diagnose=False) as pool:
            seen["child"] = pool[0]
            yield pool
            seen["done"] = True
    except AssertionError:
        if not (seen.get("done") and seen["child"].returncode == 1 and ends and ends[-1]["outcome"] == PERSON):
            raise


def victim(project, role):
    rows = observe.processes(project)
    return rows[role]["State"]["Pid"] if role in CONTAINERS else helpers(rows["engine"]["Id"])[role]


def crash(site, child, task, project, key, looks, role, moment):
    """Kill it once and write down what the pool makes of it."""
    reader, before = host_observer.HostObserver(site.release), control()
    failed = lambda **how: [(row["stage"], row["cause"], row["service"]) for row in reader._read(**how)["history"]
                            if row["state"] == "failure"]
    pid, known = victim(project, role), len(failed())
    looks.wait("list" if moment == "in the look" else "supervisor")
    os.kill(pid, signal.SIGKILL)
    killed, answers, back = time.monotonic(), [], None
    ready = task.with_name(task.name + ".restart-1") / "ready"
    replaced = False
    while (gone := time.monotonic() - killed) < LONGEST:
        answers.append((gone, answer(key)))
        if child.poll() is not None:
            break
        replaced = replaced or control()["launches"] > before["launches"]
        if back is None and not replaced:
            try:
                back = round(time.monotonic() - killed, 1) if victim(project, role) != pid else None
            except (KeyError, subprocess.CalledProcessError):
                pass
        served = answers[-1][1] == 200
        if gone > SETTLE and role == "gateway" and not served and gateway_gone() and (task / "ready").exists():
            break
        if gone > SETTLE and served and (not replaced or (ready.is_file() and ready.read_text().strip())):
            break
        time.sleep(1)
    refused = [row for row in answers if row[1] != 200]
    ended = child.poll() is not None
    alone = role == "gateway" and not ended and answers[-1][1] != 200 and gateway_gone()
    outcome = (PERSON if ended else ALONE if alone else "neither within five minutes" if answers[-1][1] != 200
               else "replaced itself" if replaced else "back by itself")
    kinds = sorted({str(status) for _, status in refused})
    row = {"part": role, "killed": moment, "look of": looks.whose(killed), "outcome": outcome, "record": failed(allow_terminal_history=ended)[known:], "part back after s": back,
           "refused": f"{len(refused)} of {len(answers)}", "with": kinds,
           "served again after s": None if ended or answers[-1][1] != 200 else
           round(next(at for at, status in answers if status == 200 and at > (refused[-1][0] if refused else -1)), 1)}
    print("CRASH", json.dumps(row), flush=True)
    assert not {401, 403} & {status for _, status in answers}, "A member was told to sign in again"
    assert outcome != "neither within five minutes", "Nobody knows what the pool is doing"
    return row


def exercise(survive, *site):
    site, failures, rows = Site(*site), [], []
    with site.prepared():
        release = site.release
        # The store's worker has another name in the rehearsal than on a real site.
        with case(failures, "which helpers there are", release=release), site.pool("look") as (_, _, _, project, _):
            names = helpers(observe.processes(project)["engine"]["Id"])
            print("Helpers of the engine:", sorted(names))
            assert {"secrets", "state", "cron", "tailscale", "events"} < set(names) and len(names) == 6
        plan = [(name, moment) for name in sorted(names) for moment in ("in the look", "right after the look")]
        plan += [(name, "in the look") for name in CONTAINERS]
        for number, (role, moment) in enumerate(plan):
            with case(failures, f"{role} dies {moment}", release=release):
                ends = []
                with any_end(site, f"crash-{number}", ends) as (child, _, task, project, _):
                    key, looks = site.key(), Looks(observe.processes(project)["engine"]["Id"])
                    try:
                        # A hit can come a moment too late, or in Gateway's look. A helper that got through dies again.
                        hits = TIMES if role not in CONTAINERS and moment == "in the look" else 1
                        for _ in range(2 * hits):
                            row = crash(site, child, task, project, key, looks, role, moment)
                            rows.append(row)
                            ends.append(row)
                            if row["outcome"] == "back by itself" and moment == "in the look" and role not in CONTAINERS:
                                time.sleep(APART - SETTLE)
                            if row["outcome"] != "back by itself" or sum(one["look of"] == "supervisor" for one in ends) >= hits:
                                break
                    finally:
                        looks.close()
                # What a person does then. The next pool only starts if that worked.
                clean(release)
                if survive and role not in CONTAINERS:
                    assert row["outcome"] == "back by itself", "A helper that came back in a second ended the pool"
                    assert "supervisor" in [one["look of"] for one in ends], "The supervisor's look was never hit"
    print("SUMMARY what follows when a part dies")
    for row in rows:
        print("SUMMARY", row["part"], "|", row["killed"], "of the", row["look of"], "|", row["outcome"], "|", row["record"], "| back", row["part back after s"],
              "| served again", row["served again after s"], "| refused", row["refused"], row["with"])
    finish(failures)

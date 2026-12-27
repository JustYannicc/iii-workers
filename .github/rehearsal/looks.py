"""The pool closes for a moment and nothing says why. Which look of the supervisor failed? The release stays as it is: a script in
front of docker and node notes when each look began and ended, its exit code and the ready answers. Nothing here is judged."""
from collections import Counter, defaultdict
from contextlib import contextmanager
import os
from pathlib import Path
import re
import secrets
import shutil
import signal
import statistics
import threading
import time

import gateway_cases
import inside_calls
import lab
import locked
from cases import finish
from pool import reader
from without import ROUTE, launches, missing

HERE = Path(__file__).resolve().parent
BAD = re.compile(r'"ready":\s*false|"state":\s*"unavailable"|errors [1-9]')
SLOW = 1.0


def watch_calls(host):
    text = (HERE / "docker_notes.sh").read_text()
    for name in ("docker", "node"):
        wrapper = host / "bin" / name
        # The host already has a node of its own there, which trusts the test's certificates.
        real = wrapper.rename(wrapper.with_name(name + "-unwatched")) if wrapper.exists() else shutil.which(name)
        wrapper.write_text(text.replace("@DOCKER@", str(real)).replace("@LOG@", str(host / "calls")))
        wrapper.chmod(0o500)


def calls(lines):
    """(began, took or None, name, what it said). Without an end it was cut off, or is still running."""
    begun, found = {}, []
    for line in lines:
        parts = line.split(" ", 3)
        if len(parts) != 4:
            continue
        at, one, what, rest = parts
        if what == "begins":
            begun[one] = float(at), rest.strip()
        elif one in begun:
            began, name = begun.pop(one)
            found.append((began, float(at) - began, name, rest.strip().removeprefix(name).strip()))
    return sorted([*found, *((began, None, name, "no end") for began, name in begun.values())], key=lambda call: call[0])


def wrong(call):
    _, took, _, said = call
    return took is None or not said.startswith("exit 0") or BAD.search(said) is not None


def reasons(found, closed_at):
    """The looks that can have closed the pool: failed or slow, over shortly before the file went, or still open then."""
    return [call for call in found if closed_at - 12 <= call[0] <= closed_at + 0.3
            and (wrong(call) or call[1] > SLOW) and (call[1] is None or call[0] + call[1] >= closed_at - 6)]


class Watcher(threading.Thread):
    """The file that lets requests in, looked at five times a second, and requests of members beside it."""

    def __init__(self, pool, key, members=1, pause=1.0):
        super().__init__(daemon=True)
        self.ready, self.pool, self.over = pool.live() / "ready", pool, threading.Event()
        self.closings, self.answers = [], []
        self.members = [threading.Thread(target=self.member, args=(key, pause), daemon=True) for _ in range(members)]

    def member(self, key, pause):
        while not self.over.is_set():
            began = time.time()
            try:
                status = inside_calls.request(inside_calls.MODEL, inside_calls.TURN, gateway_cases.headers(key), timeout=20)[0]
            except Exception as error:
                status = type(error).__name__
            self.answers.append((began, status))
            # A refusal comes at once. Asking again without a pause would take the pool's processor while it recovers.
            self.over.wait(pause if status == 200 else max(pause, 0.5))

    def run(self):
        for member in self.members:
            member.start()
        closed = None
        while not self.over.is_set():
            there = self.ready.exists()
            if not there and closed is None:
                closed = time.time()
            elif there and closed is not None:
                self.closings.append((closed, time.time()))
                closed = None
            self.over.wait(0.2)
        if closed is not None:
            self.closings.append((closed, None))


@contextmanager
def watched(pool, key, title, expected=None, **options):
    """Prints every closing outside the outage this job makes itself, with the looks that can have caused it."""
    path, watcher = pool.host / "calls.all", Watcher(pool, key, **options)
    before, began, terminal = len(path.read_text().splitlines()), time.time(), len(pool.log.read_text().splitlines())
    launched = launches()
    print("PHASE", title, flush=True)
    watcher.start()
    outage = {}
    try:
        yield outage
    finally:
        time.sleep(3)
        watcher.over.set()
        watcher.join(5)
        found = calls(path.read_text().splitlines()[before:])
        own = [(start, end) for start, end in watcher.closings
               if outage and start <= outage["back"] + 1 and (end is None or end >= outage["gone"])]
        others = [closing for closing in watcher.closings if closing not in own]
        refused = [at for at, status in watcher.answers if status != 200]
        print("  answers", dict(Counter(status for _, status in watcher.answers)))
        print("  requests", len(watcher.answers), "refused", len(refused), "closings", len(watcher.closings), "of them in my own outage", len(own))
        for start, end in others:
            print("  CLOSED at", round(start - began, 1), "after the return" if outage and start > outage["back"] else "",
                  round(start - outage["back"], 1) if outage else "", "for", None if end is None else round(end - start, 1),
                  "refused in it", sum(start - 0.5 <= at <= (end or start) + 1 for at in refused))
            for at, took, name, said in reasons(found, start) or [(start, None, "NO FAILED OR SLOW LOOK FOUND", "")]:
                print("     look", name, "began", round(at - start, 2), "took", None if took is None else round(took, 2), said[:170])
        times = defaultdict(list)
        for _, took, name, _ in found:
            times[name].append(took)
        for name, all_of in sorted(times.items()):
            ended = [took for took in all_of if took is not None]
            print("  LOOKS", name, len(all_of), "without an end", len(all_of) - len(ended), "median",
                  round(statistics.median(ended), 2) if ended else None, "slowest", round(max(ended), 2) if ended else None)
        if launches() != launched:
            print("  THE POOL WAS REPLACED in this phase. What came after it is not in these numbers.")
        print("  processors", os.cpu_count(), "load", [round(value, 1) for value in os.getloadavg()])
        print("  terminal since then", [line for line in pool.log.read_text().splitlines()[terminal:]
                                        if line.startswith(("Managed ", "Readiness grace", "Pools watchdog", "Waiting for something", "A serving check", "Not registered", "Every serving", "Admission is closed"))])


def outage(wall, pool, key, entry, title):
    with watched(pool, key, title) as marks:
        marks["gone"] = time.time()
        # Until the way back is set, everything counts as my own.
        marks["back"] = float("inf")
        with missing(wall, pool, entry):
            time.sleep(180)
        marks["back"] = time.time()
        lab.wait(lambda: (pool.live() / "ready").exists(), 120, "The pool did not open again")
        # The supervisor opens a few seconds after the return. That one belongs to the outage too.
        marks["back"] = time.time()
        time.sleep(200)


def name_server(pool, key, title):
    """The name server is gone for a moment, ten times, at a different point of the supervisor's round each time."""
    with watched(pool, key, title):
        for turn in range(10):
            os.kill(int((lab.LAB / "names.pid").read_text()), signal.SIGTERM)
            print("  name server gone", turn, flush=True)
            time.sleep(1.5)
            lab.answer_names()
            time.sleep(15 + turn * 0.7)


def exercise(work, host, tasks, install, node_trust, supervise, _):
    failures = []
    wall = lab.Firewall()
    wall.close()
    # Not watched: that asks Docker for every container each 1.5 s, which would stand among the noted looks.
    traffic = lab.Traffic()
    with locked.site(work, install, node_trust, host, wall, traffic) as (pool, candidate, cluster):
        reader(pool, "private-" + secrets.token_hex(12))
        locked.first(pool)
        pool.stop()
        watch_calls(host)
        with pool.step(failures, "every look noted"):
            pool.start()
            locked.turn_again(pool, cluster, 120)
            key = inside_calls.signed_in_key(pool.host)
            with watched(pool, key, "nothing happens, five minutes"):
                time.sleep(300)
            outage(wall, pool, key, ROUTE, "office route away for three minutes, firewall closed")
            outage(wall, pool, key, "ipify", "address check away for three minutes, firewall closed")
            name_server(pool, key, "name server gone for 1.5 s, ten times, firewall closed")
            for chain in ("OUTPUT", "DOCKER-USER"):
                wall.rule("-F", chain)
            outage(wall, pool, key, ROUTE, "office route away for three minutes, no firewall")
            # Last, because it can end the pool.
            with watched(pool, key, "eight members with hardly a pause, three minutes, no firewall", members=8, pause=0.2):
                time.sleep(180)
            pool.stop()
    finish(failures)

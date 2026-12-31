"""Can one person's script close the pool for everybody, or end it for good?

The policy lets one person have 24 answers running at once, as the guide sets it. A script with that person's one key keeps 24
requests open and sends the next one the moment one is answered or refused, whatever the refusal says about waiting. Beside it a
second person asks once every two seconds. Each round has a fresh start, and after the load comes a quiet minute. More kinds of
rounds: a script that waits as long as it is told, one that keeps twice as many requests open as the person may have, and in the
job `greedy-wide` 200 and 600 open.

In every round of the candidate the pool never closes, let alone ends for good, and the second person gets at least 95 % of
their requests. Rounds of the earlier release are not judged. In `greedy-wide` they show that the load is real: with 200 open the
earlier release closes. The speed of the machine is measured first, as in `busy`, and on a fast one the writer of both releases
gets less processor time.
"""
from collections import Counter
import json
from pathlib import Path
import resource
import subprocess
import threading
import time

import database
import first_start
import gateway_cases
import inside_calls
import pool14
import routes
from cases import case, clean, finish
from pool14 import Answer, every_account, for_good, is_open, key, operator
from store_burst import KINDS, PEOPLE, PERSON, ROUTE_MS, STREAMS
from store_busy import WARM, WARM_RATE, Keys, Writer, less, measure, noted, refusals, send, statuses
from store_states import Table

HERE = Path(__file__).resolve().parent
LOAD, QUIET, EVERY = 60, 60, 2
# What the second person gets in every round of the candidate, whatever the script does.
BESIDE = .95
# (release, kind of script, requests it keeps open).
PLAN = ([("candidate", "at once", PERSON)] * 2 + [("candidate", "waits as told", PERSON)] + [("candidate", "at once, twice as many", 2 * PERSON)] * 2)
# The pool lets 128 requests wait for their turn, all people together, and refuses the next one at once, whoever sends it.
# Its listener takes 512 connections. A script that simply starts everything at once can ask for more.
WIDE = ([(name, "at once, more than can wait", 200) for name in ("candidate", "earlier", "candidate", "candidate", "candidate")]
        + [(name, "at once, more than can connect", 600) for name in ("candidate", "earlier", "candidate")])


class Connections(threading.Thread):
    """How many connections to the pool's address this machine has, looked at every second. The second person's one is among them."""

    def __init__(self):
        super().__init__(daemon=True)
        self.stop, self.most = threading.Event(), 0
        self.start()

    def run(self):
        while not self.stop.wait(1):
            self.most = max(self.most, open_to(inside_calls.PORT, [Path("/proc/net/tcp"), Path("/proc/net/tcp6")]))


def open_to(port, files):
    """Established connections whose far end has this port. Pure, so it can be tried."""
    rows = [line.split() for file in files if file.exists() for line in file.read_text().splitlines()[1:]]
    return sum(row[3] == "01" and int(row[2].rsplit(":", 1)[1], 16) == port for row in rows)


class Script:
    """So many requests open at once with one key, sent by a program of its own."""

    def __init__(self, bearer, open_, patient):
        def request(kind):
            model = {"model": pool14.MODELS[kind][0], "stream": True}
            if kind == "claude":
                return {"path": "/v1/messages", "body": json.dumps({**model, "max_tokens": 32, "messages": [{"role": "user", "content": "hello"}]})}
            return {"path": inside_calls.MODEL, "body": json.dumps({**model, "input": "hello"})}

        self.connections = Connections()
        self.child = subprocess.Popen(["node", HERE / "greedy_script.mjs"], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
        # The key goes in here and nowhere else.
        self.child.stdin.write(json.dumps({
            "host": inside_calls.HOST, "port": inside_calls.PORT, "open": open_, "patient": patient, "seconds": LOAD, "kinds": [request(kind) for kind in KINDS],
            "headers": {**gateway_cases.headers(bearer), "anthropic-version": "2023-06-01"}}))
        self.child.stdin.close()
        assert self.child.stdout.readline() == "started\n", "The script did not start"

    def finish(self):
        """What it says of itself, once its last request has ended."""
        self.connections.stop.set()
        try:
            said = self.child.stdout.read()
            assert self.child.wait(timeout=90) == 0, "The script failed"
        finally:
            self.child.kill()
        return {**json.loads(said), "connections at most": self.connections.most}


class Other:
    """A second person with one request every two seconds, whatever becomes of the last one."""

    def __init__(self, bearer):
        self.bearer, self.stop, self.answers = bearer, threading.Event(), []
        self.thread = threading.Thread(target=self.run, daemon=True)
        self.thread.start()

    def run(self):
        while True:
            self.answers.append(Answer("claude", self.bearer))
            if self.stop.wait(EVERY):
                return

    def finish(self):
        self.stop.set()
        self.thread.join(timeout=10)
        for answer in self.answers:
            answer.join(timeout=60)
        waited = sorted(answer.waited for answer in self.answers if answer.complete)
        return {"asked": len(self.answers), "served": len(waited), "wait s, median, slowest": [waited[len(waited) // 2], waited[-1]] if waited else [],
                "refused": sum(answer.status not in (None, 200) for answer in self.answers), "no connection": sum(answer.status is None for answer in self.answers),
                "cut": sum(answer.status == 200 and not answer.complete for answer in self.answers), "not served": refusals(self.answers)}


def one_round(table, pool, host, release, name, kind, open_, cpus):
    less(pool, cpus)
    greedy, other = key(host), key(host, "proof-person-2")
    # Two answers on each account, 14 for each of the two: within the limit of 24.
    every_account(pool, [greedy, other])
    answers, _, _ = send([greedy], WARM_RATE, WARM)
    for answer in answers:
        answer.join(timeout=60)
    table.note(f"{name}: warm-up, {WARM_RATE} a second for {WARM} s", f"{sum(answer.complete for answer in answers)} of {len(answers)} served")
    time.sleep(10)
    writer, closed, shown = Writer(pool.project), pool14.Closings(lambda: is_open(pool), .1), len(pool14.lines(pool))
    script = Script(greedy, open_, kind == "waits as told")
    began, person = time.time(), Other(other)
    time.sleep(LOAD)
    sent = time.time()
    person.stop.set()
    calm = []
    while time.time() < sent + QUIET:
        calm.append(Answer("claude", other))
        time.sleep(1)
    asked = script.finish()
    beside = person.finish()
    for answer in calm:
        answer.join(timeout=60)
    opened, alive = is_open(pool), pool.child.poll() is None
    history = [entry for entry in operator(release) if (entry.get("at") or 0) / 1000 >= began]
    row = {"script": kind, "open at once": open_, "ended for good": for_good(alive, opened, history), "supervisor still runs": alive, "open at the end": opened,
           "record": json.loads(first_start.CONTROL.read_bytes())["state"], "closed (second, for seconds)": closed.finish(), "the script": asked,
           "the second person": beside, "quiet minute": f"{sum(answer.complete for answer in calm)} of {len(calm)} served",
           "serves again, seconds after the load": next((round(answer.ended - sent, 1) for answer in calm if answer.complete), None),
           "status answers during the load": statuses(noted(host), began, sent), "writer during the load": writer.between(began, sent)}
    writer.stop.set()
    table.note(f"RESULT, {name}", row)
    table.note(f"{name}: what the host's history says", dict(Counter(f"{entry['state']} {entry['cause']}" for entry in history)))
    for line in pool14.lines(pool)[shown:][-8:]:
        print("   terminal A:", line[:160], flush=True)
    return row


def promised(rows):
    """What each round of the candidate has to show, and what it showed. Pure, so it can be tried."""
    for number, (release, row) in enumerate(rows, 1):
        if release == "candidate":
            name, beside = f"round {number}, {row['open at once']} open", row["the second person"]
            yield f"{name}: the pool doesn't end for good", not row["ended for good"], row["record"]
            yield f"{name}: it never closes", not row["closed (second, for seconds)"], row["closed (second, for seconds)"]
            yield (f"{name}: the second person gets at least {BESIDE:.0%}", beside["asked"] > 0 and beside["served"] >= BESIDE * beside["asked"],
                   f"{beside['served']} of {beside['asked']}")


def summed(rows):
    """For each kind of script and release: rounds, ends for good, the longest closing, and what the second person got."""
    found = {}
    for release, row in rows:
        own = found.setdefault(f"{row['script']}, {row['open at once']} open, {release}", {"rounds": 0, "ended for good": 0, "rounds with a closing": 0,
                                                                                         "second person served": 0, "second person asked": 0})
        own["rounds"] += 1
        own["ended for good"] += row["ended for good"]
        own["rounds with a closing"] += bool(row["closed (second, for seconds)"])
        own["second person served"] += row["the second person"]["served"]
        own["second person asked"] += row["the second person"]["asked"]
        own.setdefault("second person served in each round, %", []).append(round(100 * row["the second person"]["served"] / row["the second person"]["asked"], 1))
    return found


def exercise(work, host, tasks, installer, node_trust, *, plan=PLAN):
    ca = work / "ca"
    node_trust(host, ca)
    pool14.watch_docker(host)
    one, two = json.loads((work / "approved.json").read_bytes())
    releases = {"earlier": installer(work, host, one, 1, 1), "candidate": installer(work, host, two, 2, 2)}
    first, failures = releases["earlier"], []
    # Each open request is an open file, and so many are more than a program may have by itself.
    _, most = resource.getrlimit(resource.RLIMIT_NOFILE)
    resource.setrlimit(resource.RLIMIT_NOFILE, (most, most))
    (host / "limits.json").write_text(json.dumps({name: {"cpus": 2, "memoryMiB": 2048} for name in first.images}))
    table, rows = Table("greedy", failures), []
    with database.provision(host, first.directory, ca) as (dsn, _), routes.issuer(host, ca, dsn) as check:
        pool14.prepare(host, ca, streams=STREAMS)
        pool14.route_takes(host, ROUTE_MS)
        cpus = None
        # The speed is measured with many people and without the limit, as in `busy`.
        with case(failures, "how fast the machine is", release=first.directory), pool14.started(host, first.directory, tasks / "speed") as pool:
            pool.ready()
            check(pool.project, first.images, directory_only=True, seeded=PEOPLE - 1)
            pool.front()
            cpus = measure(table, pool, Keys(host, PEOPLE))
        if failures:
            finish(failures)
        path = host / "inputs/access.json"
        config = json.loads(path.read_bytes())
        config["policy"]["maxConcurrent"] = PERSON
        path.write_text(json.dumps(config))
        for number, (name, kind, open_) in enumerate(plan, 1):
            release, task = releases[name].directory, f"round-{number}-{name}"
            with case(failures, f"round {number}, {name}: {kind}", release=release):
                with pool14.started(host, release, tasks / task) as pool:
                    pool.ready()
                    pool.front()
                    rows.append((name, one_round(table, pool, host, release, task, kind, open_, cpus)))
                # A pool that waits for a person gets the guide's steps before the next round.
                clean(release)
        table.note("RESULT, in all", summed(rows))
    table.cell("every round could be counted", len(rows) == len(plan), f"{len(rows)} of {len(plan)}")
    for name, good, seen in promised(rows):
        table.cell(name, good, seen)
    beside = [row["closed (second, for seconds)"] for name, row in rows if name == "earlier" and row["open at once"] == 200]
    if beside:
        table.cell("with 200 open the earlier release closes on this machine, so the load is real", all(beside), beside)
    table.sign_ins()
    finish(failures)


def wide(*usual):
    """Only the part with so many requests open that they don't all find a place to wait."""
    exercise(*usual, plan=WIDE)

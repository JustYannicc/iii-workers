"""Can one person's script close the pool for everybody, or end it for good?

The policy lets one person have 24 answers running at once, as the guide sets it. A script with that person's one key keeps 24
requests open and sends the next one the moment one is answered or refused, whatever the refusal says about waiting. Beside it a
second person asks once every two seconds. Two releases take turns on this machine, each round with a fresh start. After the
load comes a quiet minute. Two more kinds of rounds, one for each release: a script that waits as long as it is told, and one that
keeps twice as many requests open as the person may have.

Nothing here judges a release: it counts. It is only wrong if a round could not be counted. The speed of the machine is
measured first, as in `busy`, and on a fast one the writer of both releases gets less processor time.
"""
from collections import Counter
import json
import os
import threading
import time

import database
import first_start
import pool14
import routes
from cases import case, clean, finish
from pool14 import Answer, every_account, key
from store_burst import KINDS, PEOPLE, PERSON, ROUTE_MS, STREAMS
from store_busy import WARM, WARM_RATE, Keys, Writer, is_open, less, measure, noted, operator, refusals, send, statuses
from store_states import Table

LOAD, QUIET, EVERY = 60, 60, 2
# (release, kind of script, requests it keeps open). The order is swapped every round.
PLAN = ([(name, "at once", PERSON) for name in ("earlier", "candidate", "candidate", "earlier", "earlier", "candidate")]
        + [(name, "waits as told", PERSON) for name in ("candidate", "earlier")]
        + [(name, "at once, twice as many", 2 * PERSON) for name in ("earlier", "candidate")])


class Script:
    """So many requests open at once with one key. Whatever comes back, the next one follows."""

    def __init__(self, bearer, open_, patient):
        self.bearer, self.patient, self.stop, self.lock = bearer, patient, threading.Event(), threading.Lock()
        self.answers, self.began, self.busy = [], time.time(), os.times()
        self.threads = [threading.Thread(target=self.run, args=(number,), daemon=True) for number in range(open_)]
        for thread in self.threads:
            thread.start()

    def run(self, number):
        while not self.stop.is_set():
            answer = Answer(KINDS[number % 4], self.bearer)
            answer.join(timeout=60)
            with self.lock:
                self.answers.append(answer)
            number += 1
            if answer.status is None:
                # Nobody answered at all. Without a pause this would only keep the machine busy.
                self.stop.wait(.1)
            elif self.patient and answer.status != 200:
                self.stop.wait(int(answer.retry_after or 1))

    def finish(self):
        self.stop.set()
        used, seconds = os.times(), time.time() - self.began
        for thread in self.threads:
            thread.join(timeout=65)
        with self.lock:
            answers = list(self.answers)
        return answers, {"sent": len(answers), "sent a second": round(len(answers) / seconds, 1), "served": sum(answer.complete for answer in answers),
                         "not served": refusals(answers),
                         "processors the test itself used": round((used.user + used.system - self.busy.user - self.busy.system) / seconds, 2)}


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
                "not served": refusals(self.answers)}


def for_good(alive, opened, history):
    """Whether the pool needs a person. One that has given up can still let answers finish for 85 seconds, so its own process
    says nothing yet. Pure, so it can be tried."""
    gave_up = any(entry.get("cause") == "readiness_grace_expired" for entry in history)
    return not opened and (gave_up or not alive and any(entry.get("needsPerson") for entry in history))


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
    began, person = time.time(), Other(other)
    script = Script(greedy, open_, kind == "waits as told")
    time.sleep(max(0, began + LOAD - time.time()))
    sent = time.time()
    _, asked = script.finish()
    beside, calm = person.finish(), []
    while time.time() < sent + QUIET:
        calm.append(Answer("claude", other))
        time.sleep(1)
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
    return found


def exercise(work, host, tasks, installer, node_trust):
    ca = work / "ca"
    node_trust(host, ca)
    pool14.watch_docker(host)
    one, two = json.loads((work / "approved.json").read_bytes())
    releases = {"earlier": installer(work, host, one, 1, 1), "candidate": installer(work, host, two, 2, 2)}
    first, failures = releases["earlier"], []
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
        for number, (name, kind, open_) in enumerate(PLAN, 1):
            release, task = releases[name].directory, f"round-{number}-{name}"
            with case(failures, f"round {number}, {name}: {kind}", release=release):
                with pool14.started(host, release, tasks / task) as pool:
                    pool.ready()
                    pool.front()
                    rows.append((name, one_round(table, pool, host, release, task, kind, open_, cpus)))
                # A pool that waits for a person gets the guide's steps before the next round.
                clean(release)
        table.note("RESULT, in all", summed(rows))
    table.cell("every round could be counted", len(rows) == len(PLAN), f"{len(rows)} of {len(PLAN)}")
    table.sign_ins()
    finish(failures)

"""Four times as many new requests as one pool is meant for. Does it still serve afterwards, or does it end for good?

Two releases take turns on this one machine and the same database, each round with a fresh start: earlier, candidate, candidate,
earlier, and all of that once more. Each round sends 40 new short requests a second for a minute, whatever the pool does, and then
only one a second for another minute. Machines differ in speed, and a fast one bears this load. So the speed is measured first,
and on a fast machine the writer of both releases gets less processor time, until as few requests are served at 20 a second as
on a slow one. No file of either release is changed.

Nobody is promised that such a load is served. But the candidate never ends for good, and it is no worse than the earlier release
beside it on the same machine: it serves at least three quarters as many requests, and its longest closings last at most half as
long again. Two rounds of one release differ by more than a factor of two, so a smaller difference shows nothing here.
"""
from collections import Counter
import json
from pathlib import Path
import subprocess
import threading
import time

import database
import first_start
import observe
import pool14
import routes
from cases import case, clean, finish
from pool14 import Answer, every_account, for_good, is_open, key, operator
from store_burst import KINDS, PEOPLE, ROUTE_MS, STREAMS
from store_states import Table

ORDER = ("earlier", "candidate", "candidate", "earlier") * 2
RATE, LOAD, QUIET, WARM_RATE, WARM = 40, 60, 60, 10, 60
# No worse than the earlier release: this share of its served requests, and so many times its longest closings.
SERVES, CLOSES = .75, 1.5
# The writer's processor time in a second at ten requests a second: about 0.5 on a fast machine, about 1 on a slow one.
SLOW = .85
# What a slow machine served of the 1,200 requests at 20 a second.
TRY_RATE, TRY, FEWEST, MOST = 20, 60, 300, 550
# The status answers "starting" when its own look takes longer than this.
STATUS_MS = 1500
# A member's key lasts 15 minutes, a round takes about four, and 14 sign-ins take two.
KEY_SECONDS = 560


class Writer(threading.Thread):
    """What the writer's container used and how often it was slowed down, every half second. It keeps the last figures of a
    container that is gone, and never fails."""

    def __init__(self, project):
        super().__init__(daemon=True)
        container = observe.processes(project)["pools"]["Id"]
        self.file, self.stop, self.rows = Path(f"/sys/fs/cgroup/system.slice/docker-{container}.scope/cpu.stat"), threading.Event(), []
        self.look()
        self.start()

    def look(self):
        try:
            seen = dict(line.split() for line in self.file.read_text().splitlines())
            self.rows.append((time.time(), int(seen["usage_usec"]) / 1e6, int(seen.get("nr_throttled", 0))))
        except (OSError, ValueError, KeyError):
            pass

    def run(self):
        while not self.stop.wait(.5):
            self.look()

    def between(self, since, until):
        rows = [row for row in self.rows if since <= row[0] <= until]
        if len(rows) < 2:
            return None
        (first, used, held), (last, after, more) = rows[0], rows[-1]
        return {"processor, average": round((after - used) / (last - first), 2), "slowed down": more - held, "seconds seen": round(last - first)}


def send(bearers, rate, seconds):
    """New short requests at a steady pace, whatever the pool does. The answers, when it began and when the last one was sent."""
    answers, began = [], time.time()
    while (number := len(answers)) < rate * seconds:
        answers.append(Answer(KINDS[number % 4], bearers[number % len(bearers)]))
        time.sleep(max(0, began + (number + 1) / rate - time.time()))
    return answers, began, time.time()


def ended(answers):
    for answer in answers:
        answer.join(timeout=60)
    return sum(answer.complete for answer in answers)


def refusals(answers):
    return dict(Counter(f"{answer.status} {answer.code}, Retry-After {answer.retry_after}" for answer in answers if not answer.complete))


def statuses(rows, since, until):
    """The supervisor's questions for the writer's status that began in that time: rows of the note file, `at who begins|ends rest`.
    Pure, so it can be tried."""
    begun, took, late, not_ready = {}, [], 0, Counter()
    for row in rows:
        at, one, what, rest = row.split(" ", 3)
        name = rest.split(" ", 1)[0]
        if name != "pools::status":
            continue
        if what == "begins":
            if since <= float(at) <= until:
                begun[one] = float(at)
        elif one in begun:
            ms = round(1000 * (float(at) - begun.pop(one)))
            took.append(ms)
            late += ms >= STATUS_MS
            for reason in ("starting", "access_unavailable", "ledger_unavailable", "draining"):
                not_ready[reason] += f'"reason":"{reason}"' in rest.replace(" ", "")
    took.sort()
    return {"answers": len(took), "ms, median, 95 %, slowest": [took[len(took) // 2], took[int(len(took) * .95)], took[-1]] if took else [],
            f"took {STATUS_MS} ms or more": late, "not ready": {word: count for word, count in not_ready.items() if count},
            "never ended": len(begun)}


def noted(host):
    path = host / "calls-failed.all"
    return path.read_text().splitlines() if path.exists() else []


def less(pool, cpus):
    """The writer's share of the processors. Only this container, and only on this disposable machine."""
    if cpus is not None:
        subprocess.run(["docker", "update", "--cpus", str(cpus), observe.processes(pool.project)["pools"]["Id"]], check=True, capture_output=True, timeout=30)


class Keys:
    """The same people for every round. They sign in again before a key ends."""

    def __init__(self, host, people):
        self.host, self.people, self.at, self.rows = host, people, 0.0, []

    def fresh(self):
        if time.time() - self.at > KEY_SECONDS:
            began = time.time()
            self.rows = [key(self.host)] + [key(self.host, f"proof-person-{number}") for number in range(2, self.people + 1)]
            # The first key is the oldest one.
            self.at = began
        return self.rows


def warmed(table, pool, name, bearers):
    """Ten new requests a second, as many as one pool is meant for. Afterwards the Gateway knows what a request takes."""
    every_account(pool, bearers[0])
    writer = Writer(pool.project)
    answers, began, sent = send(bearers, WARM_RATE, WARM)
    served = ended(answers)
    used = writer.between(began, sent)
    writer.stop.set()
    table.note(f"{name}: {WARM_RATE} a second for {WARM} s", {"served": f"{served} of {len(answers)}", "writer": used, "refused": refusals(answers)})
    return used["processor, average"] if used else None


def measure(table, pool, keys):
    """How fast this machine is, and how much processor time the writers get in every round. None: what the release gives them."""
    bearers = keys.fresh()
    speed = warmed(table, pool, "how fast the machine is", bearers)
    assert speed, "The writer's processor time could not be read"
    slow = speed >= SLOW
    cpus, low, high = None, .3, 2.0
    for tries in range(1, 6):
        time.sleep(15)
        writer = Writer(pool.project)
        answers, began, sent = send(bearers, TRY_RATE, TRY)
        served, used = ended(answers), writer.between(began, sent)
        writer.stop.set()
        table.note(f"{TRY_RATE} a second for {TRY} s, try {tries}", {
            "writer may use": cpus or "2, as installed", "served": f"{served} of {len(answers)}", "writer": used})
        if slow or served < MOST and (served >= FEWEST or cpus is None) or tries == 5:
            break
        # Too many served: less. Too few: more. The first step goes by the speed.
        if served >= MOST:
            high = cpus or high
        else:
            low = cpus
        cpus = round(2 * speed if tries == 1 else (low + high) / 2, 2)
        less(pool, cpus)
    table.note("RESULT, this machine", {"writer's processor time at 10 a second": speed, "counts as": "slow" if slow else "fast",
                                        "writer may use in every round": cpus or "2, as installed"})
    return cpus


def one_round(table, pool, host, release, name, bearers, cpus):
    """The load, then a quiet minute. What is left of the pool."""
    less(pool, cpus)
    warmed(table, pool, name, bearers)
    time.sleep(10)
    writer, closed = Writer(pool.project), pool14.Closings(lambda: is_open(pool), .1)
    shown = len(pool14.lines(pool))
    answers, began, sent = send(bearers, RATE, LOAD)
    # Does it serve again, and how soon? One request a second, from the last one of the load on.
    calm = []
    while time.time() < sent + QUIET:
        calm.append(Answer("claude", bearers[0]))
        time.sleep(1)
    served = ended(answers)
    ended(calm)
    again = next((round(answer.ended - sent, 1) for answer in sorted(calm, key=lambda row: row.asked) if answer.complete), None)
    opened, alive, now = is_open(pool), pool.child.poll() is None, time.time()
    record = json.loads(first_start.CONTROL.read_bytes())
    history = [row for row in operator(release) if (row.get("at") or 0) / 1000 >= began]
    row = {"ended for good": for_good(alive, opened, history), "supervisor still runs": alive, "open at the end": opened,
           "replaced by itself": record.get("launches"), "record": record["state"],
           "closed (second, for seconds)": closed.finish(), "served": served, "asked": len(answers),
           "serves again, seconds after the load": again, "status answers during the load": statuses(noted(host), began, sent),
           "writer during the load": writer.between(began, sent), "last request answered after seconds": round(max(answer.ended or now for answer in answers) - began, 1)}
    writer.stop.set()
    table.note(f"RESULT, {name}", row)
    table.note(f"{name}: refused", refusals(answers))
    table.note(f"{name}: what the host's history says", dict(Counter(f"{entry['state']} {entry['cause']}" for entry in history)))
    for line in pool14.lines(pool)[shown:][-12:]:
        print("   terminal A:", line[:160], flush=True)
    return row


def lasted(length):
    """Seconds of one closing. One that never ended is written as `34 and still closed`."""
    return float(length.split()[0]) if isinstance(length, str) else length


def counted(rows):
    """What each release did in all its rounds. Pure, so it can be tried."""
    found = {}
    for name in ("earlier", "candidate"):
        own = [row for who, row in rows if who == name]
        longest = [max((lasted(length) for _, length in row["closed (second, for seconds)"]), default=0) for row in own]
        served = [row["served"] for row in own]
        found[name] = {"rounds": len(own), "ended for good": sum(row["ended for good"] for row in own),
                       "replaced by itself": sum(bool(row["replaced by itself"]) for row in own),
                       "served in each round": served, "served, on average": round(sum(served) / max(1, len(own))),
                       "longest closing of each round, s": longest, "longest closing, on average, s": round(sum(longest) / max(1, len(own)), 1)}
    return found


def no_worse(seen):
    """Whether the candidate serves as many and closes as short as the earlier release, as far as this can tell them apart."""
    old, new = seen["earlier"], seen["candidate"]
    return (new["served, on average"] >= SERVES * old["served, on average"],
            new["longest closing, on average, s"] <= max(1, CLOSES * old["longest closing, on average, s"]))


def exercise(work, host, tasks, installer, node_trust):
    ca = work / "ca"
    node_trust(host, ca)
    pool14.watch_docker(host)
    one, two = json.loads((work / "approved.json").read_bytes())
    releases = {"earlier": installer(work, host, one, 1, 1), "candidate": installer(work, host, two, 2, 2)}
    first, failures = releases["earlier"], []
    (host / "limits.json").write_text(json.dumps({name: {"cpus": 2, "memoryMiB": 2048} for name in first.images}))
    table, rows, keys = Table("busy", failures), [], Keys(host, PEOPLE)
    with database.provision(host, first.directory, ca) as (dsn, _), routes.issuer(host, ca, dsn) as check:
        pool14.prepare(host, ca, streams=STREAMS)
        pool14.route_takes(host, ROUTE_MS)
        cpus = None
        with case(failures, "how fast the machine is", release=first.directory), pool14.started(host, first.directory, tasks / "speed") as pool:
            pool.ready()
            check(pool.project, first.images, directory_only=True, seeded=PEOPLE - 1)
            pool.front()
            cpus = measure(table, pool, keys)
        if failures:
            finish(failures)
        table.note("who sends", f"{PEOPLE} made-up people with one key each, up to 400 requests at once for one of them, as in the job `steady`")

        for number, name in enumerate(ORDER, 1):
            release, task = releases[name].directory, f"round-{number}-{name}"
            with case(failures, f"round {number}, {name}", release=release):
                with pool14.started(host, release, tasks / task) as pool:
                    pool.ready()
                    pool.front()
                    rows.append((name, one_round(table, pool, host, release, task, keys.fresh(), cpus)))
                # A pool that waits for a person gets the guide's steps before the next round.
                clean(release)
    seen = counted(rows)
    table.note("RESULT, in all", seen)
    table.cell("four rounds of each release could be counted", all(row["rounds"] == 4 for row in seen.values()), [who for who, _ in rows])
    if rows:
        serves, closes = no_worse(seen)
        table.cell("the candidate never ends for good", not seen["candidate"]["ended for good"], seen["candidate"]["ended for good"])
        table.cell(f"it serves at least {SERVES:.0%} of what the earlier release serves", serves, [row["served, on average"] for row in seen.values()])
        table.cell(f"its longest closings last at most {CLOSES} times as long", closes, [row["longest closing, on average, s"] for row in seen.values()])
    table.sign_ins()
    finish(failures)

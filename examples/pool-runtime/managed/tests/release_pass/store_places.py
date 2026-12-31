"""One person with thirty agents and room for twenty-four answers: do the twenty-four places stay as full as before?

Each agent sends its next request as soon as its answer is over. Whoever is refused waits exactly as long as it is told. Answers
last five to twenty seconds, the same ones in every round. Two releases take turns on this machine, each round with a fresh start.
The made-up provider notes when each answer begins and ends, and from that comes how many ran at the same time.

A place that stays empty while somebody waits for it is what is looked for. Half a place on average is the margin: in a simulation
the way refusals work decides over 0.1 places if nothing is wrong, and over four if everybody has to wait after a refusal.
"""
from collections import Counter
import json
import threading
import time

import database
import pool14
import routes
from cases import case, clean, finish
from pool14 import Answer, ended_for_good, every_account, is_open, key
from store_burst import KINDS, PERSON, ROUTE_MS, STREAMS
from store_busy import noted, statuses
from store_denied import lasts
from store_states import Table

ORDER = ("earlier", "candidate", "candidate", "earlier") * 2
AGENTS, SETTLE, MEASURED, MARGIN = 30, 20, 180, .5
# The provider sees a place only from a request's arrival to its answer's end, not while the old answer is booked and the next request
# is on its way. That may cost up to two places. If fewer are in use, there was too little to do and nothing is shown.
ENOUGH = 22
# The provider hears of an answer's end and of the next request over two connections, so more than allowed counts only if it lasts.
BLINK = .25


def running(events, since, until):
    """(how many ran at the same time on average, the most that lasted). `events`: (seconds, +1 or -1). Pure."""
    live, at, area, most, marks = 0, since, 0.0, 0, []
    for when, change in sorted(events):
        if when >= until:
            break
        if when > at:
            area += live * (when - at)
            marks.append((live, when - at))
            at = when
        live += change
    marks.append((live, until - at))
    area += live * (until - at)
    for number in sorted({count for count, _ in marks}, reverse=True):
        # How long at least so many ran without a pause.
        longest = lasted = 0.0
        for count, seconds in marks:
            lasted = lasted + seconds if count >= number else 0.0
            longest = max(longest, lasted)
        if longest > BLINK:
            most = number
            break
    return round(area / (until - since), 2), most


class Agents:
    """They go on until told to stop, and wait as they are told."""

    def __init__(self, bearer):
        self.bearer, self.stop = bearer, threading.Event()
        self.served, self.told, self.waits, self.lock = Counter(), Counter(), [], threading.Lock()
        # Since when each agent wants a place. One that has an answer running wants none.
        self.wanted = dict.fromkeys(range(AGENTS), time.time())
        self.threads = [threading.Thread(target=self.run, args=(number,), daemon=True) for number in range(AGENTS)]
        for thread in self.threads:
            thread.start()

    def run(self, number):
        turn = 0
        while not self.stop.is_set():
            answer = Answer(KINDS[number % 4], self.bearer, last=lasts(number, turn))
            answer.join(timeout=170)
            with self.lock:
                if answer.complete:
                    self.served[number] += 1
                    self.waits.append(round(answer.first - self.wanted[number], 2))
                    self.wanted[number] = answer.ended
                else:
                    self.told[f"{answer.status} {answer.code}, Retry-After {answer.retry_after}"] += 1
            if answer.complete:
                turn += 1
            else:
                self.stop.wait(int(answer.retry_after or 1))

    def finish(self):
        self.stop.set()
        for thread in self.threads:
            thread.join(timeout=60)


def around(rows, closed, began):
    """What the pool said of itself from three seconds before each closing until it was over: (second, for ms, answer). Pure."""
    begun, said = {}, []
    for row in rows:
        at, one, what, rest = row.split(" ", 3)
        if rest.split(" ", 1)[0] != "pools::status":
            continue
        if what == "begins":
            begun[one] = float(at)
        elif one in begun:
            since = begun.pop(one)
            said.append((round(since - began, 1), round(1000 * (float(at) - since)), rest[len("pools::status "):].strip()[:200]))
    return [(second, length, [row for row in said if second - 3 <= row[0] <= second + float(str(length).split()[0])]) for second, length in closed]


def one_round(table, pool, host, name):
    person, other = key(host), key(host, "proof-person-2")
    every_account(pool, [person, other])
    time.sleep(5)
    closed, began = pool14.Closings(lambda: is_open(pool), .1), time.time()
    agents = Agents(person)
    time.sleep(SETTLE + MEASURED)
    until = time.time()
    agents.finish()
    events = [(row["at"] / 1000, 1 if row["what"] == "turn" else -1) for row in pool.provider.events(since=began) if row["what"] in ("turn", "over")]
    average, most = running(events, began + SETTLE, until)
    waits = sorted(agents.waits)
    without = [number for number in range(AGENTS) if not agents.served[number]]
    shut = closed.finish()
    row = {"places in use": average, "most at once": most, "agents served": len(agents.served), "answers of the least served one": min(
        (agents.served[number] for number in range(AGENTS)), default=0), "answers": sum(agents.served.values()), "refused": dict(agents.told),
        "wait for a place s, median, 95 %, longest": waits and [waits[len(waits) // 2], waits[int(len(waits) * .95)], waits[-1]],
        "agents without any turn": len(without), "longest wait of all, s": max([*agents.waits, *(round(until - agents.wanted[number], 1) for number in without)], default=None),
        "closed (second, for seconds)": shut, "ended for good": ended_for_good(pool, began)}
    table.note(f"RESULT, {name}", row)
    table.note(f"{name}: the pool's status meanwhile", statuses(noted(host), began, until))
    for closing in around(noted(host), shut, began):
        table.note(f"{name}: a closing (second, for seconds, what the status said: second, ms, answer)", closing)
    return row


def judged(rows):
    """(what, whether it is so, the numbers) for all rounds. Pure, so it can be tried."""
    use = {name: [row["places in use"] for who, row in rows if who == name] for name in ("earlier", "candidate")}
    average = {name: round(sum(values) / max(1, len(values)), 2) for name, values in use.items()}
    yield ("four rounds of each release", all(len(values) == 4 for values in use.values()), use)
    # Otherwise there was nothing to give away.
    yield (f"the earlier release keeps more than {ENOUGH} of the {PERSON} places in use, so the load is right", average["earlier"] > ENOUGH, average)
    yield (f"the candidate keeps as many in use, but for {MARGIN} at most", average["candidate"] >= average["earlier"] - MARGIN, average)
    own = [row for who, row in rows if who == "candidate"]
    yield (f"never more than {PERSON} at once", all(row["most at once"] <= PERSON for row in own), [row["most at once"] for row in own])
    # An agent whose answer is over asks again at once and mostly gets its own place back, so one that waits can go without for a
    # whole round. That is the same in both releases, and only a difference would be news.
    served = {name: [row["agents served"] for who, row in rows if who == name] for name in ("earlier", "candidate")}
    yield (f"as many of the {AGENTS} agents get a turn, but for one on average", sum(served["candidate"]) / max(1, len(served["candidate"])) >= sum(
        served["earlier"]) / max(1, len(served["earlier"])) - 1, served)
    yield ("somebody was refused, so the limit was met", all(row["refused"] for row in own), [row["refused"] for row in own])
    yield ("it never closes", not any(row["closed (second, for seconds)"] or row["ended for good"] for row in own), [row["closed (second, for seconds)"] for row in own])


def exercise(work, host, tasks, installer, node_trust):
    ca = work / "ca"
    node_trust(host, ca)
    pool14.watch_docker(host)
    one, two = json.loads((work / "approved.json").read_bytes())
    releases = {"earlier": installer(work, host, one, 1, 1), "candidate": installer(work, host, two, 2, 2)}
    first, failures, rows = releases["earlier"], [], []
    (host / "limits.json").write_text(json.dumps({name: {"cpus": 2, "memoryMiB": 2048} for name in first.images}))
    table = Table("own-limit", failures)
    with database.provision(host, first.directory, ca) as (dsn, _), routes.issuer(host, ca, dsn) as check:
        pool14.prepare(host, ca, streams=STREAMS, person=PERSON)
        pool14.route_takes(host, ROUTE_MS)
        for number, name in enumerate(ORDER, 1):
            release, task = releases[name], f"round-{number}-{name}"
            with case(failures, f"round {number}, {name}", release=release.directory):
                with pool14.started(host, release.directory, tasks / task) as pool:
                    pool.ready()
                    if number == 1:
                        check(pool.project, release.images, directory_only=True, seeded=1)
                    pool.front()
                    rows.append((name, one_round(table, pool, host, task)))
                clean(release.directory)
    for name in ("earlier", "candidate"):
        table.note(f"TO KNOW, NOT JUDGED, {name}, each round: (agents without any turn, longest wait in s)", [
            (row["agents without any turn"], row["longest wait of all, s"]) for who, row in rows if who == name])
    for what, good, seen in judged(rows):
        table.cell(what, good, seen)
    table.sign_ins()
    finish(failures)

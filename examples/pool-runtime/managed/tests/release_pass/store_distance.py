"""How many new requests a second does the pool serve when each answer of its database takes longer?

One pool of the candidate, and between it and its database a relay whose delay is changed while the pool runs: 0, 0.5, 1, 1.5, 2 and 4 ms
more for each answer, half of the jobs in the other order. With each delay 3, 5, 7 and 10 new requests a second for a minute each, and
where some are refused also the paces in between, until the highest one without a refusal is known. Nothing above ten is tried.

Under load the relay itself may need a moment more. So `SELECT 1` is measured through it during each pace too, and that is the delay which
counts for this pace.

Before that seven a second without a delay say whether the machine is a fast or a slow one. In the jobs `by_hand` a fast one gives Gateway
and writer only as much processor time as a slow one would, and every result then says SLOWED BY HAND: a hint, no proof.

Nothing here judges the pool. Red means only that something wasn't measured.
"""
import json
import statistics
import sys
import threading
import time

import database
import pool14
import routes
from cases import case, clean, finish
from pool14 import Answer, burst, every_account
from store_burst import PEOPLE, ROUTE_MS, STREAMS, asked_for_one, at_rate, ready_again
from store_long import INSTALLED, SLOW, share, slowed, speed
from store_quarter import People, Seconds
from store_restarts import control
from store_slow import HERE, answer_time, slower
from store_states import Table

DELAYS = (0, .5, 1, 1.5, 2, 4)
RATES, LONG, FIRST = (3, 5, 7, 10), 60, 7
PAUSE, ALONE, QUIET, POOLS = 10, 20, 10, 4
# Keys last 15 minutes, and Gateway lets fourteen people sign in only within more than two. So new ones only when these would end soon.
RENEW = 780
# No pace begins later than this after the job's own beginning, so that its figures are always printed before the machine is taken away.
LAST = 62 * 60


def next_pace(seen):
    """The pace that says most about where refusals begin, or None if that is known. `seen`: {pace: whether nothing was refused}. Pure."""
    bad = min((rate for rate, fine in seen.items() if not fine), default=None)
    if bad is None:
        return None
    good = max((rate for rate in seen if rate < bad), default=0)
    return (good + bad) // 2 if bad - good > 1 else None


def highest(seen):
    """The highest pace up to which nothing was refused, 0 if there is none. Pure."""
    bad = min((rate for rate, fine in seen.items() if not fine), default=float("inf"))
    return max((rate for rate in seen if rate < bad), default=0)


def one_after_the_other(rows):
    """From (what one answer of the database takes, what one request takes), both in ms: how many answers a request waits for one after the
    other. That is the slope of the line through them. Pure."""
    if len({x for x, _ in rows}) < 2:
        return None
    line = statistics.linear_regression(*zip(*rows))
    return round(line.slope, 1), round(line.intercept)


def valid(people):
    """Keys that last through the next pace. The pool is quiet while the new ones are fetched."""
    if people.ages()[1] > RENEW:
        people.fresh()


class Distance:
    def __init__(self, relay):
        self.relay, self.ms = relay, 0

    def set(self, ms):
        """The new delay. Returns how many answers were handed on so far."""
        self.ms = ms
        self.relay.stdin.write(f"{ms}\n")
        self.relay.stdin.flush()
        return json.loads(self.relay.stdout.readline())


def alone(people, distance, ms):
    """Requests one after the other on a quiet pool: median ms to the first byte and to the end, and the database's answers for each."""
    before = distance.set(ms)["answers"]
    time.sleep(QUIET)
    began, quiet = time.time(), distance.set(ms)["answers"]
    rows = []
    for number in range(ALONE):
        answer = Answer("claude", people.one(number))
        answer.join(timeout=60)
        rows.append(answer)
        time.sleep(.2)
    idle = (quiet - before) / QUIET * (time.time() - began)
    good = [row for row in rows if row.complete]
    assert good, "Not one request alone was served"
    return {"served": f"{len(good)} of {ALONE}", "first byte ms": round(1000 * statistics.median(row.first - row.asked for row in good)),
            "end ms": round(1000 * statistics.median(row.ended - row.asked for row in good)),
            "answers of the database for each": round((distance.set(ms)["answers"] - quiet - idle) / ALONE, 1),
            "answers a second when quiet": round((quiet - before) / QUIET, 1)}


def measured(pool, table, people, cluster, distance, ask, rate, cpus=0):
    """One pace for a minute, with the processors that the writer and the relay used on average, and what `ask` found in the middle of it."""
    # A writer that was replaced runs in new containers, which nobody has slowed yet.
    pool.project = control()["project"]
    if cpus:
        slowed(pool, cpus)
    postgres = int((cluster.data / "postmaster.pid").read_text().split("\n", 1)[0])
    before, during = distance.set(distance.ms)["own processor s"], []

    def look():
        time.sleep(LONG / 3)
        try:
            during.append(ask())
        except Exception as error:  # noqa: BLE001 - told: an overloaded database may not let anybody in
            during.append((0, None, type(error).__name__, None))

    seconds, since, looking = Seconds(pool.project, postgres), time.time(), threading.Thread(target=look, daemon=True)
    looking.start()
    try:
        seen = at_rate(pool, table, [people.one(number) for number in range(PEOPLE)], rate, LONG, cluster, judged=False)
    finally:
        seconds.stop.set()
    seen["writer's processors"] = speed(seconds.rows, since, since + LONG)
    seen["relay's processors"] = round((distance.set(distance.ms)["own processor s"] - before) / (time.time() - since), 2)
    looking.join(timeout=70)
    seen["SELECT 1 during it"] = during[0] if during else (0, None, "no end", None)
    seen["ready again after s"] = ready_again(pool, 60)
    time.sleep(PAUSE)
    return seen


def with_delay(pool, table, people, cluster, distance, host, ca, found, until, cpus):
    """Everything with one delay, put into `found` at once, so that a step that fails costs nothing that was measured before it."""
    ms = found["ms"]
    print("  More for each answer of the database, ms:", ms, "| so far", distance.set(ms), flush=True)
    found["SELECT 1"] = answer_time(host, ca)
    table.note(f"RESULT, {ms} ms more: what `SELECT 1` takes: (how many, median, 95 %, slowest) in ms", found["SELECT 1"])
    valid(people)
    found["alone"] = alone(people, distance, ms)
    table.note(f"RESULT, {ms} ms more: one request alone", found["alone"])
    paces = list(RATES)
    while paces and time.time() < until:
        rate = paces.pop(0)
        valid(people)
        # New keys take more than two minutes.
        if time.time() >= until:
            break
        began = time.time()
        found["paces"][rate] = seen = measured(pool, table, people, cluster, distance, lambda: answer_time(host, ca), rate, cpus)
        table.note(f"RESULT, {ms} ms more, {rate} a second", seen)
        if gone := pool14.ended_for_good(pool, began):
            found["ended for good at"] = rate
            table.note(f"{ms} ms more, {rate} a second: THE POOL ENDED FOR GOOD", gone)
            pool14.evidence(pool)
            return
        if not paces and (more := next_pace({rate: row["served"] == row["asked"] for rate, row in found["paces"].items()})):
            paces.append(more)
    if time.time() < until:
        found["56 at once"] = burst(pool, people.one(0), 56)
        table.note(f"RESULT, {ms} ms more: 56 in the same moment", found["56 at once"])
        ready_again(pool, 60)
        time.sleep(PAUSE)
        found["finished"] = True


def summary(table, found):
    """The table for the reader, one line for each delay and pace."""
    for row in sorted(found, key=lambda one: one["ms"]):
        fine = {rate: seen["served"] == seen["asked"] for rate, seen in row["paces"].items()}
        # Without a refusal up to ten a second there is nothing more to look for. Otherwise the next pace has to be a refused one.
        known = set(RATES) <= set(fine) and next_pace(fine) is None
        table.note(f"SUMMARY, {row['ms']} ms more", {"highest pace without a refusal": highest(fine), "sure": known, "SELECT 1, median ms": row.get("SELECT 1", (0, None))[1],
                                                     "one alone": row.get("alone")})
        for rate, seen in sorted(row["paces"].items()):
            first = seen["first byte s, median, 95 %, slowest"]
            print("    ", f"{row['ms']:>4} ms | {rate:>2} a second | served {seen['served']} of {seen['asked']} | first byte {first} |",
                  f"SELECT 1 during it, median and 95 % ms {seen['SELECT 1 during it'][1:3]} | writer {seen["writer's processors"]} relay {seen["relay's processors"]} |",
                  f"Gateway not ready at {seen['Gateway not ready at']} | refused {seen['refused']}", flush=True)
    for what in ("first byte ms", "end ms"):
        rows = [(row["SELECT 1"][1], row["alone"][what]) for row in found if "alone" in row]
        table.note(f"SUMMARY, one request alone, {what}: (answers it waits for one after the other, ms without any)", one_after_the_other(rows))


def exercise(work, host, tasks, installer, node_trust, order, by_hand):
    until = time.time() + LAST
    ca, candidate = pool14.install(work, host, installer, node_trust)
    release, failures, found = candidate.directory, [], []
    table, people, cpus = Table("distance", failures), People(host), None
    left = sorted(DELAYS, reverse=order == "down")
    with database.provision(host, release, ca) as (dsn, cluster), routes.issuer(host, ca, dsn) as check:
        pool14.prepare(host, ca, streams=STREAMS)
        pool14.route_takes(host, ROUTE_MS)
        table.note("RESULT, without the relay: what `SELECT 1` takes: (how many, median, 95 %, slowest) in ms", lambda: answer_time(host, ca))
        for number in range(1, POOLS + 1):
            if not left or time.time() > until:
                break
            # A new pool only after one that needs a person.
            with case(failures, f"pool {number}", release=release), \
                    slower(host, cluster, 0, (sys.executable, "-IBS", HERE / "distant_database.py")) as relay, \
                    pool14.started(host, release, tasks / f"distance-{number}") as pool:
                table.note("seconds to ready", round(pool.ready(), 1))
                if number == 1:
                    check(pool.project, candidate.images, directory_only=True, seeded=PEOPLE - 1)
                pool.front()
                people.fresh()
                every_account(pool, people.one(0))
                distance = Distance(relay)
                if cpus is None:
                    # The machine as it is, and a pool that is warm.
                    speed_ = measured(pool, table, people, cluster, distance, lambda: answer_time(host, ca), FIRST)["writer's processors"]
                    assert speed_, "The writer's processor time could not be read"
                    cpus = share(speed_) if by_hand and speed_ < SLOW else 0
                    kind = "FAST, SLOWED BY HAND" if cpus else "slow machine" if speed_ >= SLOW else "fast machine"
                    table = Table(f"distance, {kind}", failures)
                    table.note("RESULT, this machine", {"counts as": kind, f"the writer's processors at {FIRST} a second": speed_,
                                                        "Gateway and writer may use, each": cpus or f"{INSTALLED}, as installed"})
                    table.note("one request and the database", lambda: asked_for_one(pool, table, people.one(0), cluster))
                if cpus:
                    slowed(pool, cpus)
                while left and time.time() < until:
                    found.append({"ms": left.pop(0), "paces": {}})
                    with case(failures, f"{found[-1]['ms']} ms more"):
                        with_delay(pool, table, people, cluster, distance, host, ca, found[-1], until, cpus)
                    if pool.child.poll() is not None or "ended for good at" in found[-1]:
                        break
            clean(release)
    table.cell("every delay was measured", not left and all("finished" in row for row in found), {row["ms"]: sorted(row["paces"]) for row in found})
    if found:
        summary(table, found)
    table.sign_ins()
    finish(failures)

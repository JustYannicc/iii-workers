"""Fifty agents on Claude accounts that run low. The provider's figures move with every answer, so that the pool can learn.

Nine accounts begin with 40 % (or less) left and pass 20, 10 and 5 % on the way, the tenth is used up from the start. Who is
refused while there really was something left, how long are they told to wait, and how much does reach a full account?
"""
from collections import Counter
import math
import threading
import time

import database
import pool14
import routes
from cases import case, finish
from pool14 import CLAUDE, SLOTS
from store_agents import Keys, work
from store_burst import PEOPLE, PERSON, ROUTE_MS, STREAMS
from store_states import MINUTE, Table

AGENTS, FULL = 50, CLAUDE[-1]
# D290's own estimate: what was on its way may still arrive at an account that has just become full, eight at most.
FULL_IN_ALL, FULL_ON_ONE = 20, 8
# What is left at the start, percent of an answer, seconds of an answer, pause after it (or a request every 7 s), minutes,
# minutes to learn what an answer takes, and from how much really left nobody may be refused. Running answers must fit at 1 %
# each, and so must those that ended since the account last said how much is left: eight at once, so up to 9 % and rounding.
CASES = {"low": (40, .1, lambda number, turn: 4 + (number + turn) % 3, False, 13, 3, 10),
         "lowlong": (25, .25, lambda number, turn: 30 + (number * 7 + turn * 11) % 11, True, 20, 5, 10)}
# Refusing early may cost time, never what the accounts still have: so much of it has to be used in the end, in percent.
USED_UP = 97


def truly_left(pool, began, left, cost):
    """A function: what the fullest and the emptiest of the nine really had left at a time, in percent."""
    over = {slot: [] for slot in CLAUDE if slot != FULL}
    for row in pool.provider.events("over", since=began):
        if row["slot"] in over:
            over[row["slot"]].append(row["at"] / 1000)

    def at(moment):
        each = [left - cost * sum(end <= moment for end in ends) for ends in over.values()]
        return min(each), max(each)
    return at


class Bookings(threading.Thread):
    """What the Gateway has booked on each account and how many answers run there, every five seconds."""

    def __init__(self, cluster):
        super().__init__(daemon=True)
        self.cluster, self.stop, self.seen = cluster, threading.Event(), []
        self.start()

    def run(self):
        while not self.stop.wait(5):
            try:
                self.seen.append((time.time(), pool14.booked(self.cluster)))
            except Exception as error:  # Only for the printed figures. It never makes the job red.
                print("  bookings not read:", type(error).__name__, flush=True)

    def at(self, moment):
        return next((rows for when, rows in reversed(self.seen) if when <= moment), {})


def around(pool, began, left, cost, bookings):
    """A function: the best account at a time. What it shows (whole percents, as the provider says it), what the Gateway has
    booked there, how many answers run, and how many ended since the account last said how much is left."""
    rows = {what: {slot: [] for slot in CLAUDE if slot != FULL} for what in ("over", "turn")}
    for what, slots in rows.items():
        for row in pool.provider.events(what, since=began):
            if row["slot"] in slots:
                slots[row["slot"]].append(row["at"] / 1000)

    def at(moment):
        really = {slot: left - cost * sum(end <= moment for end in ends) for slot, ends in rows["over"].items()}
        best = max(really, key=really.get)
        heard = max((when for when in rows["turn"][best] if when <= moment), default=began)
        share, live = bookings.at(moment).get(best, (None, None))
        return {"second": round(moment - began), "really": round(really[best], 1), "shown": math.ceil(really[best] - 1e-6), "booked": share,
                "running": live, "ended, in no figure": sum(heard - 2 < end <= moment for end in rows["over"][best])}
    return at


def exercise(place, host, tasks, installer, node_trust, *, job):
    ca, candidate = pool14.install(place, host, installer, node_trust)
    release, failures = candidate.directory, []
    table = Table(job, failures)
    left, cost, lasts, pause, minutes, learns, enough = CASES[job]
    with database.provision(host, release, ca) as (dsn, cluster), routes.issuer(host, ca, dsn) as check:
        pool14.prepare(host, ca, streams=STREAMS, person=PERSON)
        pool14.route_takes(host, ROUTE_MS)
        pool14.Provider(host).settings(quota={"round": 1, "answer": cost, "used": {
            slot: 100 if slot == FULL else 100 - left if slot in CLAUDE else 10 for slot in SLOTS}})
        with case(failures, job, release=release), pool14.started(host, release, tasks / job) as pool:
            table.note("seconds to ready", round(pool.ready(), 1))
            check(pool.project, candidate.images, directory_only=True, seeded=PEOPLE - 1)
            pool.front()
            keys, shares, bookings = Keys(host), pool14.Booked(cluster, job), Bookings(cluster)
            began, seen, _ = work(keys, AGENTS, minutes * MINUTE, lasts, pause, kinds=("claude",))
            shares.stop.set()
            bookings.stop.set()
            keys.stop.set()
            report(pool, table, began, seen, left, cost, learns * MINUTE, enough, bookings)
    table.sign_ins()
    finish(failures)


def report(pool, table, began, seen, left, cost, learns, enough, bookings):
    really = truly_left(pool, began, left, cost)
    bands = {}
    early = []
    for at, answer in sorted(seen, key=lambda row: row[0]):
        low, high = really(at)
        band = next((name for floor, name in ((20, "over 20 %"), (10, "10 to 20 %"), (5, "5 to 10 %"), (0.001, "up to 5 %"))
                     if high > floor), "all used up")
        row = bands.setdefault(band, {"asked": 0, "refused": 0, "told to wait": Counter()})
        row["asked"] += 1
        if answer.status != 200:
            row["refused"] += 1
            row["told to wait"][f"{answer.status} {wait_of(answer)}"] += 1
            if high > 5 and at > began + learns:
                early.append((round(at - began), round(high, 1), answer.status))
    for band, row in bands.items():
        table.note(f"FIGURES, the best account really had left: {band}", {**row, "told to wait": dict(row["told to wait"])})
    wrong = [row for row in early if row[1] > enough]
    table.cell(f"after {round(learns / MINUTE)} minutes nobody is refused while an account really has more than {enough} % left",
         not wrong, (len(wrong), "second, really left, status", wrong[:10]))
    if enough > 5:
        close = [row for row in early if row[1] <= enough]
        table.note(f"FIGURES, refused with 5 to {enough} % really left, not judged", (len(close), dict(sorted(Counter(
            f"{math.ceil(row[1] - 1e-6)} % shown" for row in close).items()))))
        best = around(pool, began, left, cost, bookings)
        for row in close[:400]:
            print("  refused:", best(began + row[0]), flush=True)
        for row in wrong[:100]:
            print("  refused ABOVE the bar:", best(began + row[0]), flush=True)
    some = [answer for at, answer in seen if answer.status == 429 and really(at)[1] > 5]
    table.cell("a 429 while something is left says 1 to 45 seconds", all(
        1 <= int(answer.retry_after or 0) <= 45 for answer in some), dict(Counter(wait_of(answer) for answer in some)))
    turns = Counter(row["slot"] for row in pool.provider.events("turn", since=began))
    full = Counter(row["slot"] for row in pool.provider.events("full", since=began))
    tenth, nine = full.pop(FULL, 0), {slot: full[slot] for slot in CLAUDE if slot != FULL}
    table.cell("nothing at all is sent to the account that was used up from the start", turns[FULL] + tenth == 0,
         {"served": turns[FULL], "refused by the provider": tenth})
    table.cell(f"at most {FULL_IN_ALL} requests reached one of the nine when it was full, at most {FULL_ON_ONE} on one account",
         sum(nine.values()) <= FULL_IN_ALL and max(nine.values()) <= FULL_ON_ONE, (sum(nine.values()), nine))
    over = Counter(row["slot"] for row in pool.provider.events("over", since=began))
    ends = {slot: round(100 - left + cost * over[slot], 2) for slot in nine}
    table.note("FIGURES, used in the end by the provider's own count, in percent", (max(ends.values()), ends))
    table.note("FIGURES, served by each account", dict(turns))
    # An account that got more than it had left doesn't make up for another one.
    used = 100 * sum(min(left, cost * over[slot]) for slot in nine) / (left * len(nine))
    table.cell(f"the limits still get used up: at least {USED_UP} % of what the nine had left", used >= USED_UP, round(used, 1))


def wait_of(answer):
    if answer.retry_after is None:
        return "no time"
    seconds = int(answer.retry_after)
    return f"{seconds} s" if seconds <= 2 else "3 to 45 s" if seconds <= 45 else "46 s to 5 min" if seconds <= 300 else "longer"

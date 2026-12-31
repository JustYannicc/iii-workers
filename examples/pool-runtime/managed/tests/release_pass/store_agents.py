"""How many agents is one pool enough for? Seventy work at the same time, five for each of fourteen people.

An agent starts its next request about seven seconds after the last one began, and the answer runs for most of that time.
Then the same agents get long answers and pause for seven seconds between them. Beyond that is only to know.
"""
from collections import Counter
import threading
import time

import database
import pool14
import routes
from cases import case, finish
from pool14 import SLOTS, Answer, every_account, key, once
from store_burst import PEOPLE, PERSON, ROUTE_MS, STREAMS
from store_states import MINUTE, Table

# Five of seven agents use Claude, as five of seven accounts are Claude's.
KINDS = ("claude", "claude", "codex", "claude", "claude", "codex", "claude")
KEY_LASTS = 9 * MINUTE


class Keys(threading.Thread):
    """Everybody's key, renewed before it ends. The Gateway takes six sign-ins a minute."""

    def __init__(self, host):
        super().__init__(daemon=True)
        self.host, self.stop = host, threading.Event()
        self.names = ["proof-member"] + [f"proof-person-{number}" for number in range(2, PEOPLE + 1)]
        self.held = {name: (key(host, name), time.time()) for name in self.names}
        self.start()

    def run(self):
        while not self.stop.wait(2):
            name = min(self.names, key=lambda who: self.held[who][1])
            if time.time() - self.held[name][1] > KEY_LASTS:
                try:
                    self.held[name] = (key(self.host, name), time.time())
                except AssertionError:
                    time.sleep(10)

    def of(self, number):
        return self.held[self.names[number % PEOPLE]][0]


def work(keys, agents, seconds, lasts, pause, kinds=KINDS):
    """Each agent sends one request after the other. `pause`: from the end of an answer, or else from its beginning."""
    seen, end, most, live = [], time.time() + seconds, [0], [0]
    lock = threading.Lock()

    def agent(number):
        time.sleep(number * 7 / agents)
        turn = 0
        while time.time() < end:
            began = time.time()
            with lock:
                live[0] += 1
                most[0] = max(most[0], live[0])
            answer = Answer(kinds[number % len(kinds)], keys.of(number), last=lasts(number, turn))
            answer.join(timeout=170)
            with lock:
                live[0] -= 1
                seen.append((began, answer))
            turn += 1
            time.sleep(7 if pause else max(0, began + 7 - time.time()))

    began = time.time()
    threads = [threading.Thread(target=agent, args=(number,), daemon=True) for number in range(agents)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(timeout=seconds + 200)
    return began, seen, most[0]


def judged(pool, table, name, began, seen, most, seconds, *, only_shown=False):
    good = sorted(answer.waited for _, answer in seen if answer.complete)
    bad = [(round(at - began), f"{answer.status} {answer.code}, Retry-After {answer.retry_after}") for at, answer in seen
           if not answer.complete]
    what = {"asked": len(seen), "a second": round(len(seen) / seconds, 1), "most at once": most, "refused or cut": dict(
        Counter(word for _, word in bad)), "first and last of those at second": bad and [min(bad)[0], max(bad)[0]],
        "first byte s, median, 95 %, slowest": good and [good[len(good) // 2], good[int(len(good) * .95)], good[-1]]}
    unready = [round(at - began) for at, part, value in pool.changes if part == "front" and value != 200 and at > began]
    if only_shown:
        table.note(f"TO KNOW, NOT JUDGED: {name}", (what, f"not ready at {unready}"))
        return
    table.cell(f"{name}: every request served", not bad, what)
    table.cell(f"{name}: median first byte under a second", bool(good) and good[len(good) // 2] < 1, what[
        "first byte s, median, 95 %, slowest"])
    table.cell(f"{name}: ready all the time", not unready, unready)


def shared(events, since, until):
    """How many requests each account served in that time. Pure, so it can be tried."""
    seen = Counter(row["slot"] for row in events if since <= row["at"] / 1000 < until)
    return {slot: seen[slot] for slot in SLOTS}


def exercise(place, host, tasks, installer, node_trust):
    ca, candidate = pool14.install(place, host, installer, node_trust)
    release, failures = candidate.directory, []
    table = Table("agents", failures)
    with database.provision(host, release, ca) as (dsn, cluster), routes.issuer(host, ca, dsn) as check:
        pool14.prepare(host, ca, streams=STREAMS, person=PERSON)
        pool14.route_takes(host, ROUTE_MS)
        with case(failures, "agents", release=release), pool14.started(host, release, tasks / "agents") as pool:
            table.note("seconds to ready", round(pool.ready(), 1))
            check(pool.project, candidate.images, directory_only=True, seeded=PEOPLE - 1)
            pool.front()
            keys = Keys(host)
            for name, agents, seconds, lasts, pause, shown in (
                    ("70 agents, a request every 7 s", 70, 12 * MINUTE, lambda number, turn: 4 + (number + turn) % 3, False, False),
                    ("70 agents, answers of 20 to 50 s", 70, 12 * MINUTE, lambda number, turn: 20 + (number * 7 + turn * 11) % 31,
                     True, False),
                    ("100 agents, a request every 7 s", 100, 4 * MINUTE, lambda number, turn: 4 + (number + turn) % 3, False, True)):
                shares = pool14.Booked(cluster, name)
                with case(failures, name):
                    began, seen, most = work(keys, agents, seconds, lasts, pause)
                    judged(pool, table, name, began, seen, most, seconds, only_shown=shown)
                    # In the second half, so that no account falls out while the pool works.
                    each = shared(pool.provider.events("turn", since=began), began + seconds / 2, began + seconds)
                    if shown:
                        table.note(f"TO KNOW, NOT JUDGED: {name}: served by each account in the second half", each)
                    else:
                        table.cell(f"{name}: every account serves in the second half", all(each.values()), each)
                shares.finish(table if not shown else Table("agents, to know, not judged", []))
                time.sleep(75)
            keys.stop.set()
            table.cell("still serves", once("claude", keys.of(0)) == 200, pool.readyz())
            with case(failures, "after the load, 28 at the same time"):
                time.sleep(60)
                every_account(pool, [keys.of(1), keys.of(2)], even=False)
    table.sign_ins()
    finish(failures)
